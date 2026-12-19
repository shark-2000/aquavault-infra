terraform {
  required_providers {
    oci = {
      source  = "oracle/oci"
      version = "9.7.1"
    }
  }
}

provider "oci" {
  auth                = "APIKey"
  config_file_profile = "DEFAULT"
  region              = "ap-mumbai-1"
  tenancy_ocid        = var.tenancy_ocid
}