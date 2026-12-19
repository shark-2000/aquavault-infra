
import oci

config = oci.config.from_file()

print("Region:", config["region"])

oci.config.validate_config(config)
print("Configuration validated.")

identity = oci.identity.IdentityClient(config)

response = identity.list_availability_domains(
    compartment_id=config["tenancy"]
)

print("HTTP status:", response.status)
print("Availability domains:", len(response.data))

for domain in response.data:
    print(domain.name)
