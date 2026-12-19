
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


variable "admin_cidr" {
  description = "Trusted public IPv4 address for SSH"
  type        = string

  validation {
    condition = (
      can(cidrnetmask(var.admin_cidr)) &&
      endswith(var.admin_cidr, "/32")
    )

    error_message = "Provide a single IPv4 address with /32."
  }
}
