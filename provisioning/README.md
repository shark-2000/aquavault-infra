# Aquavault OCI capacity retry

This optional GitHub Actions workflow attempts to provision the Mumbai A1 identity/DR VM while your PC is offline. It uses your existing Terraform-managed VCN and subnet. It does not apply your Terraform configuration, create networking, or move Pi workloads.

## Before enabling

- Confirm this is a Free Tier-only account, Mumbai is the home region, and **no other A1 allocation** is using the allowance (including other compartments).
- Check block/boot volumes across the tenancy: the 50 GB balanced boot disk must fit within the 200 GB allowance. Check Oracle's current [Always Free limits](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm). The default 2 OCPU / 12 GB size fits the documented A1 monthly allowance only if unused elsewhere. Paid accounts or other existing usage can incur charges.
- Verify GitHub Actions included usage and set a zero-overage spending guard where available. The 15-minute schedule gives up to 2,976 runs/31-day month, each with a four-minute job timeout (up to approximately 11,904 runner minutes before other workflows or policy changes). Standard GitHub-hosted runners are free for public repositories; private repositories consume included usage. Never publish credentials or Terraform state. Do not use an indefinite one-minute loop.
- Do not run local Terraform compute apply or another provisioning script concurrently.
- Use a dedicated API key and minimally privileged OCI identity where feasible; revoke the automation key after provisioning. Never commit a private key.

## GitHub configuration

In **Settings > Secrets and variables > Actions**, add these repository **secrets**:

| Secret | Value |
|---|---|
| OCI_USER_OCID | user from your working OCI config |
| OCI_TENANCY_OCID | tenancy from your working OCI config |
| OCI_FINGERPRINT | fingerprint from your working OCI config |
| OCI_PRIVATE_KEY | complete OCI API-signing PEM, including BEGIN/END lines (not your SSH key) |
| OCI_SUBNET_OCID | existing Aquavault public subnet ID, from terraform output -raw subnet_id |
| SSH_PUBLIC_KEY | single line from your SSH .pub file |
| SMTP_USER | optional Gmail address for success mail |
| SMTP_PASS | optional Gmail app password, not your normal password |
| EMAIL_TO | optional destination; defaults to SMTP_USER |

Then set repository **variables**:

| Variable | Value |
|---|---|
| OCI_FREE_ONLY_CONFIRMED | true, only after the checks above |
| OCI_RETRY_ENABLED | true to start retries; absent or false skips the job |
| OCI_NATIVE_CHAIN_ENABLED | true only after the GitHub environment wait timer is configured; otherwise native cron remains the fallback |
| OCI_ALLOW_SMALL_FALLBACK | true only if you accept a smaller 1 OCPU / 6 GB VM after a capacity rejection; default false |

Open Actions > Aquavault OCI A1 capacity retry > Run workflow > main.
A capacity rejection is an expected outcome, not an authentication error. Until native chaining is enabled, the fallback cron requests a retry every 15 minutes at minutes 02, 17, 32 and 47 (UTC); GitHub may delay or drop scheduled runs. The native chain uses a GitHub Environment wait timer instead. A 429 queues the next retry; other API errors stop the chain without further launch requests. Disable the workflow and investigate errors.

When OCI accepts a launch, the script stops making launch requests. Later runs check the instance by name before attempting another launch. When it reaches RUNNING, the workflow sends an optional email and disables itself; the public IP can always be obtained from OCI Compute. A STOPPED or otherwise existing instance is not replaced automatically. If email or workflow disabling fails, inspect the Actions log and disable manually. No SMTP credentials are necessary for provisioning.

## GitHub-native retry chain

No Cloudflare, external cron, new token, server or sleeping runner is required. GitHub's native Environment wait timer delays each follow-up attempt by 15 minutes without consuming runner time. The workflow uses the built-in repository-scoped GITHUB_TOKEN with Actions write permission to dispatch its next run. Only expected capacity rejection, rate limiting or provisioning/starting lifecycle states request a follow-up. Once RUNNING, the workflow disables itself; unexpected errors or terminal states stop the chain.

One-time configuration **inside GitHub** (from an authenticated GitHub CLI with repository admin permission):

```powershell
$repo = "shark-2000/aquavault-infra"
gh api --method PUT "repos/$repo/environments/oci-retry-delay" -F wait_timer=15
gh variable set OCI_NATIVE_CHAIN_ENABLED --body true -R $repo
gh workflow run oci-capacity-retry.yml -R $repo --ref main -f source=manual
```

Alternatively create environment `oci-retry-delay` under Settings > Environments, enable the Wait timer for 15 minutes, add the repository variable `OCI_NATIVE_CHAIN_ENABLED=true`, and run the workflow manually. The first manual run is immediate. Subsequent runs display `OCI A1 retry (native-chain)` and have a waiting delay job before any OCI call. The guard fails closed if that delay hasn't elapsed, preventing rapid redispatch if the environment is misconfigured.

Native cron runs are skipped while the chain is enabled to avoid competing dispatches. The workflow serializes provisioning attempts. Each retry targets at least 15 minutes after the preceding dispatch; GitHub queue delays and job runtime may lengthen the interval. If an unexpected error stops the chain, inspect the logs before starting another manual run. To pause, set `OCI_RETRY_ENABLED=false` and cancel any currently waiting/running workflow if needed. To return to best-effort native cron, set `OCI_NATIVE_CHAIN_ENABLED=false`. The GitHub workflow may still require a runner to become available; exact execution timing is not guaranteed.

## Restore Terraform ownership

The network resources remain in your **local Terraform state**. The SDK-created VM is not there yet. Do not run terraform apply on a compute configuration before importing it.

1. Disable the retry workflow and confirm the VM in the OCI Console. If the workflow already disabled itself, leave it disabled.
2. In your original Windows Terraform directory, ensure your compute resource is named `oci_core_instance.aquavault_identity`. If compute.tf was never committed, keep or restore your local resource definition.
3. Match the actual VM parameters (shape, OCPUs, RAM, boot disk, subnet, exact image OCID, metadata and tags) to the Terraform configuration. Replace the dynamic latest-image reference with the VM's actual image ID for predictable plans. The SDK creates 50 GB boot storage, 10 VPUs/GB, hostname identity and tag ManagedBy=CapacityRetry; change that tag to Terraform only after inspecting the plan.
4. Copy the instance OCID from OCI. In PowerShell:

```powershell
terraform state list
terraform import oci_core_instance.aquavault_identity "ocid1.instance.oc1.ap-mumbai-1.REPLACE_ME"
terraform plan
```

If the plan says replacement/destroy, stop and reconcile configuration before applying. Back up state securely and never commit it. If a launch fails ambiguously, inspect the OCI console before restarting manual launches; name checks reduce duplicate risk but are not an atomic cross-client lock.

## After provisioning

SSH as ubuntu using your original SSH private key. The existing subnet only permits TCP 22 from your configured admin /32; update that CIDR through Terraform if your home IP changes. Keep authentik/backup deployment separate; this workflow only obtains the VM. OCI can reclaim idle Always Free capacity, so keep encrypted off-instance backups and do not treat the VM as guaranteed highly available.
