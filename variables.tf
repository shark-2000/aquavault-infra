
variable "tenancy_ocid" {
  description = "Oracle Cloud tenancy OCID"
  type        = string

  validation {
    condition = startswith(
      var.tenancy_ocid,
      "ocid1.tenancy."
    )

    error_message = "Must provide a valid tenancy OCID, not a user OCID."
  }
}
