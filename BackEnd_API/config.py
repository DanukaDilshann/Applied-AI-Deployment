
import os

import json
import os

class config:

    local_file = "local.settings.json" # Try local.settings.json first (for local development)
    if os.path.exists(local_file):
        with open(local_file) as f:
            settings = json.load(f).get("Values", {})
    else:
        settings = os.environ  # fallback to environment variables in Azure

    account_name = settings.get("BLOB_ACCOUNT_NAME")
    account_key = settings.get("BLOB_ACCOUNT_KEY")
    container_name = settings.get("BLOB_CONTAINER_NAME")
    REDIS_CACHE_KEY = settings.get("REDIS_CACHE_KEY")
    REDIS_CACHE_ENDPOINT = settings.get("REDIS_CACHE_ENDPOINT")
    model = settings.get("OPENAI_API_MODEL")
    azure_endpoint = settings.get("OPENAI_ENDPOINT")
    api_key = settings.get("OPENAI_API_KEY")
    api_version = settings.get("api_version")
    DB_DRIVER = settings.get("DB_DRIVER")

    #Core DB
    DB_SERVER = settings.get("DB_SERVER")
    DB_DATABASE = settings.get("DB_DATABASE")

    #For Payroll DB
    Proll_DB_DATABASE = settings.get("Proll_DB_DATABASE")
    Proll_DB_SERVER = settings.get("Proll_DB_SERVER")


    DB_UID = settings.get("DB_UID")
    DB_PWD = settings.get("DB_PWD")

config = config()
