#!/usr/bin/env bash
# Creates the code bucket, uploads the package and deploys version v1 in the blue slot.
#   ACCOUNT=111122223333 ./scripts/setup.sh
# Requires AWS CLI v2, Node.js 22+, credentials and a Region (AWS_PROFILE / AWS_DEFAULT_REGION).
set -euo pipefail
cd "$(dirname "$0")/.."

STACK="${STACK:-wf-rollout}"

# Refuse to run against any account other than the one you name.
: "${ACCOUNT:?Set ACCOUNT to the 12-digit AWS account ID you intend to deploy to}"
ACTUAL=$(aws sts get-caller-identity --query Account --output text)
if [ "$ACTUAL" != "$ACCOUNT" ]; then
  echo "Credentials belong to account $ACTUAL, expected $ACCOUNT. Nothing was deployed." >&2
  exit 1
fi

aws cloudformation deploy --stack-name "$STACK-code" --template-file bucket.yaml --no-fail-on-empty-changeset
BUCKET=$(aws cloudformation describe-stacks --stack-name "$STACK-code" \
  --query "Stacks[0].Outputs[?OutputKey=='CodeBucketName'].OutputValue" --output text)

node scripts/zip.mjs app app.zip index.js
VERSION=$(aws s3api put-object --bucket "$BUCKET" --key app.zip --body app.zip --query VersionId --output text)

aws cloudformation deploy --stack-name "$STACK" --template-file template.yaml \
  --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset \
  --parameter-overrides "CodeBucket=$BUCKET" "BlueCodeVersion=$VERSION" BlueLabel=v1

echo "CODE_BUCKET=$BUCKET"
echo "CODE_VERSION=$VERSION"
aws cloudformation describe-stacks --stack-name "$STACK" \
  --query "Stacks[0].Outputs[].[OutputKey,OutputValue]" --output text
