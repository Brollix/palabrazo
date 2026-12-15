# Deploys Palabrazo to Cloud Run. Usage:  .\deploy.ps1 -Project MY_PROJECT
param(
  [Parameter(Mandatory = $true)][string]$Project,
  [string]$Region = 'us-central1'
)
$ErrorActionPreference = 'Stop'
$Bucket = "$Project-palabrazo"

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com storage.googleapis.com --project $Project

gcloud storage buckets describe "gs://$Bucket" --project $Project *> $null
if ($LASTEXITCODE -ne 0) {
  gcloud storage buckets create "gs://$Bucket" --project $Project --location $Region --uniform-bucket-level-access
}

$num = gcloud projects describe $Project --format="value(projectNumber)"
gcloud storage buckets add-iam-policy-binding "gs://$Bucket" `
  --member "serviceAccount:$num-compute@developer.gserviceaccount.com" `
  --role roles/storage.objectAdmin --quiet | Out-Null

# max-instances 1: running games live in the memory of a single instance (and are saved to the bucket)
gcloud run deploy palabrazo --source $PSScriptRoot --project $Project --region $Region `
  --allow-unauthenticated --max-instances 1 --cpu 1 --memory 512Mi `
  --set-env-vars "GCS_BUCKET=$Bucket" --quiet
