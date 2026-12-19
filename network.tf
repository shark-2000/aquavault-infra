
resource "oci_core_vcn" "aquavault" {
  compartment_id = var.tenancy_ocid
  display_name   = "aquavault-vcn"
  cidr_blocks    = ["10.50.0.0/16"]
  dns_label      = "aquavault"

  freeform_tags = {
    Project   = "Aquavault"
    Purpose   = "Identity and Disaster Recovery"
    ManagedBy = "Terraform"
  }
}


resource "oci_core_internet_gateway" "aquavault" {
  compartment_id = var.tenancy_ocid
  vcn_id         = oci_core_vcn.aquavault.id
  display_name   = "aquavault-igw"
  enabled        = true
}


resource "oci_core_route_table" "aquavault" {
  compartment_id = var.tenancy_ocid
  vcn_id         = oci_core_vcn.aquavault.id
  display_name   = "aquavault-public-routes"

  route_rules {
    destination       = "0.0.0.0/0"
    destination_type  = "CIDR_BLOCK"
    network_entity_id = oci_core_internet_gateway.aquavault.id
  }
}


resource "oci_core_security_list" "aquavault" {
  compartment_id = var.tenancy_ocid
  vcn_id         = oci_core_vcn.aquavault.id
  display_name   = "aquavault-security"

  ingress_security_rules {
    protocol = "6"
    source   = var.admin_cidr

    tcp_options {
      min = 22
      max = 22
    }
  }

  egress_security_rules {
    protocol    = "all"
    destination = "0.0.0.0/0"
  }
}


resource "oci_core_subnet" "aquavault" {
  compartment_id = var.tenancy_ocid
  vcn_id         = oci_core_vcn.aquavault.id
  display_name   = "aquavault-public-subnet"
  cidr_block     = "10.50.1.0/24"
  dns_label      = "public"

  prohibit_public_ip_on_vnic = false

  route_table_id = oci_core_route_table.aquavault.id

  security_list_ids = [
    oci_core_security_list.aquavault.id
  ]
}
