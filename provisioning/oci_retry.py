"""One bounded OCI A1 capacity attempt. No Terraform state is written."""
import os
import re
import smtplib
import sys
import time
from email.message import EmailMessage

import oci

NAME = "aquavault-identity-01"
SHAPE = "VM.Standard.A1.Flex"
REGION = "ap-mumbai-1"


def setting(name):
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError("Missing setting: " + name)
    return value


def output(name, value):
    with open(setting("GITHUB_OUTPUT"), "a", encoding="utf-8") as f:
        f.write(f"{name}={value}\n")


def notice(instance, compute, network):
    """Optional email; failures do not cause another launch."""
    print("Aquavault identity instance is RUNNING. See OCI Compute console.")
    output("ready", "true")
    if not os.getenv("SMTP_USER") and not os.getenv("SMTP_PASS"):
        return
    try:
        username = setting("SMTP_USER")
        password = setting("SMTP_PASS")
        attachments = oci.pagination.list_call_get_all_results(
            compute.list_vnic_attachments, instance.compartment_id,
            instance_id=instance.id).data
        ip = next((v.public_ip for a in attachments
                   if a.lifecycle_state == "ATTACHED"
                   for v in [network.get_vnic(a.vnic_id).data]
                   if v.is_primary and v.public_ip), None)
        msg = EmailMessage()
        msg["From"] = username
        msg["To"] = os.getenv("EMAIL_TO") or username
        msg["Subject"] = "Aquavault OCI identity instance ready"
        msg.set_content(f"{NAME} is RUNNING.\n"
                        f"Public IP: {ip or 'Check OCI console'}\n"
                        f"SSH: ssh ubuntu@{ip or 'PUBLIC_IP'}\n"
                        "Import the VM into Terraform before applying compute changes.")
        with smtplib.SMTP_SSL("smtp.gmail.com", 465, timeout=15) as smtp:
            smtp.login(username, password)
            smtp.send_message(msg)
        print("Email sent.")
    except Exception:
        print("::warning::Optional email failed; check OCI console.")


def capacity_error(exc):
    return exc.status == 500 and "out of host capacity" in exc.message.lower()


def main():
    if setting("OCI_FREE_ONLY_CONFIRMED") != "true":
        raise RuntimeError("Confirm Free Tier and available quota before enabling.")
    config = {
        "user": setting("OCI_USER_OCID"),
        "tenancy": setting("OCI_TENANCY_OCID"),
        "fingerprint": setting("OCI_FINGERPRINT"),
        "key_content": setting("OCI_PRIVATE_KEY"),
        "region": REGION,
    }
    oci.config.validate_config(config)
    tenancy = config["tenancy"]
    ssh = setting("SSH_PUBLIC_KEY")
    if not re.fullmatch(r"(ssh-ed25519|ssh-rsa) [A-Za-z0-9+/=]+(?: [^\r\n]+)?", ssh):
        raise RuntimeError("SSH_PUBLIC_KEY must contain one SSH public key line.")
    subnet_id = setting("OCI_SUBNET_OCID")
    if not subnet_id.startswith("ocid1.subnet."):
        raise RuntimeError("OCI_SUBNET_OCID must be a subnet OCID.")
    compute = oci.core.ComputeClient(config, timeout=(10, 35))
    network = oci.core.VirtualNetworkClient(config, timeout=(10, 35))
    identity = oci.identity.IdentityClient(config, timeout=(10, 35))
    pages = oci.pagination.list_call_get_all_results
    regions = pages(identity.list_region_subscriptions, tenancy).data
    if not any(r.region_name == REGION and r.is_home_region for r in regions):
        raise RuntimeError("Mumbai is not the tenancy home region.")
    instances = pages(compute.list_instances, tenancy).data
    existing = [i for i in instances if i.display_name == NAME
                and i.lifecycle_state != "TERMINATED"]
    if len(existing) > 1:
        raise RuntimeError("Multiple instances with target name; inspect OCI.")
    if existing:
        i = existing[0]
        if i.shape != SHAPE:
            raise RuntimeError("Existing target has an unexpected shape.")
        if i.lifecycle_state == "RUNNING":
            notice(i, compute, network)
        else:
            print("Target already exists; no launch attempted. State:", i.lifecycle_state)
            if i.lifecycle_state in ("PROVISIONING", "STARTING"):
                output("retry", "true")
        return
    if any(i.shape == SHAPE and i.lifecycle_state != "TERMINATED" for i in instances):
        raise RuntimeError("Another A1 instance exists in the root compartment; check quota.")
    subnet = network.get_subnet(subnet_id).data
    if (subnet.compartment_id != tenancy or subnet.display_name != "aquavault-public-subnet"
            or subnet.prohibit_public_ip_on_vnic or subnet.lifecycle_state != "AVAILABLE"):
        raise RuntimeError("Expected the existing Aquavault public subnet in the root compartment.")
    vcn = network.get_vcn(subnet.vcn_id).data
    if vcn.display_name != "aquavault-vcn":
        raise RuntimeError("Subnet belongs to the wrong VCN.")
    ads = pages(identity.list_availability_domains, tenancy).data
    if len(ads) != 1:
        raise RuntimeError("Expected one Mumbai availability domain.")
    images = pages(compute.list_images, tenancy, shape=SHAPE,
                   operating_system="Canonical Ubuntu",
                   operating_system_version="24.04",
                   sort_by="TIMECREATED", sort_order="DESC").data
    images = [i for i in images if i.lifecycle_state == "AVAILABLE"
              and re.match(r"^Canonical-Ubuntu-24\.04-aarch64-", i.display_name)]
    if not images:
        raise RuntimeError("No compatible Ubuntu ARM image found.")
    m = oci.core.models
    sizes = [(2, 12)]
    if os.getenv("OCI_ALLOW_SMALL_FALLBACK") == "true":
        sizes.append((1, 6))
    for cpu, ram in sizes:
        print(f"Attempting A1 with {cpu} OCPU / {ram} GB RAM.")
        details = m.LaunchInstanceDetails(
            availability_domain=ads[0].name,
            compartment_id=tenancy, display_name=NAME, shape=SHAPE,
            shape_config=m.LaunchInstanceShapeConfigDetails(ocpus=cpu, memory_in_gbs=ram),
            source_details=m.InstanceSourceViaImageDetails(
                image_id=images[0].id, boot_volume_size_in_gbs=50,
                boot_volume_vpus_per_gb=10),
            create_vnic_details=m.CreateVnicDetails(subnet_id=subnet_id,
                assign_public_ip=True, hostname_label="identity"),
            metadata={"ssh_authorized_keys": ssh},
            freeform_tags={"Project": "Aquavault", "Purpose": "Identity and Disaster Recovery",
                           "ManagedBy": "CapacityRetry"},
        )
        try:
            instance = compute.launch_instance(details,
                retry_strategy=oci.retry.NoneRetryStrategy()).data
        except oci.exceptions.ServiceError as exc:
            if capacity_error(exc):
                print("Out of host capacity; next retry will check again.")
                if (cpu, ram) != sizes[-1]:
                    time.sleep(10)
                continue
            if exc.status == 429:
                print("Rate limited; deferring to next retry.")
                output("retry", "true")
                return
            raise
        print("Launch accepted. Checking lifecycle once; no additional launches this run.")
        instance = compute.get_instance(instance.id).data
        if instance.lifecycle_state == "RUNNING":
            notice(instance, compute, network)
        else:
            print("Instance state:", instance.lifecycle_state)
            if instance.lifecycle_state in ("PROVISIONING", "STARTING"):
                output("retry", "true")
        return
    # Every configured size received a capacity rejection.
    output("retry", "true")


if __name__ == "__main__":
    try:
        main()
    except oci.exceptions.ServiceError as exc:
        print(f"::error::OCI API error HTTP {exc.status} ({exc.code}). No further attempts.")
        sys.exit(1)
    except RuntimeError as exc:
        print(f"::error::{exc}")
        sys.exit(1)
    except Exception as exc:
        print(f"::error::Unexpected {type(exc).__name__}; inspect configuration. No further attempts.")
        sys.exit(1)
