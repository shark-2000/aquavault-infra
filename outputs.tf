output "availability_domains" {
  value = data.oci_identity_availability_domains.available.availability_domains
}

output "vcn_id" {
  description = "OCID of the Aquavault VCN"
  value       = oci_core_vcn.aquavault.id
}

output "subnet_id" {
  description = "Aquavault public subnet OCID"
  value       = oci_core_subnet.aquavault.id
}