#!/usr/bin/env bash
# Deletes the Web Function stack, its log groups, and the code bucket.
#   ACCOUNT=111122223333 ./scripts/destroy.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1 # Git Bash on Windows would otherwise rewrite the log group names

STACK="${STACK:-wf-rollout}"
: "${ACCOUNT:?Set ACCOUNT to the 12-digit AWS account ID the stack is deployed in}"
ACTUAL=$(aws sts get-caller-identity --query Account --output text)
[ "$ACTUAL" = "$ACCOUNT" ] || { echo "Credentials belong to account $ACTUAL, expected $ACCOUNT. Nothing was deleted." >&2; exit 1; }

aws cloudformation delete-stack --stack-name "$STACK"
aws cloudformation wait stack-delete-complete --stack-name "$STACK"
echo "deleted $STACK"

# Lambda creates these log groups on first use, so the stack does not own them.
for group in "/aws/lambda/web/$STACK" "/aws/lambda/web/$STACK.local"; do
  aws logs delete-log-group --log-group-name "$group" 2>/dev/null || true
done

BUCKET=$(aws cloudformation describe-stacks --stack-name "$STACK-code" \
  --query "Stacks[0].Outputs[?OutputKey=='CodeBucketName'].OutputValue" --output text)
# A versioned bucket is empty only when every object version and delete marker is gone.
for kind in Versions DeleteMarkers; do
  aws s3api list-object-versions --bucket "$BUCKET" --query "$kind[].[Key,VersionId]" --output text \
    | tr -d '\r' | while read -r key version; do # the AWS CLI on Windows ends lines with CR LF
        [ "$key" = "None" ] || [ -z "$key" ] || aws s3api delete-object --bucket "$BUCKET" --key "$key" --version-id "$version" > /dev/null
      done
done
aws cloudformation delete-stack --stack-name "$STACK-code"
aws cloudformation wait stack-delete-complete --stack-name "$STACK-code"
echo "deleted $STACK-code"
