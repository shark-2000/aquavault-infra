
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
