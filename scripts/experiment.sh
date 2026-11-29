#!/usr/bin/env bash
# Runs one release under load and records what clients saw.
#
#   ACCOUNT=111122223333 ./scripts/experiment.sh <name> <seconds> <Parameter=Value>...
#
# It starts two load generators against the endpoint:
#   short requests  20 per second, each waits 200 ms on the server
#   long requests   one every 2 seconds, each waits 20 s on the server (in flight during the switch)
# After 60 seconds it updates the stack with the parameters you pass, and it logs the
# time of every step to results/<name>-events.log.
#
# Set ROLLBACK_MINUTES to update the stack with the 5xx alarm as a CloudFormation
# rollback trigger and that many minutes of monitoring after the update.
set -euo pipefail
cd "$(dirname "$0")/.."
export MSYS_NO_PATHCONV=1 # Git Bash on Windows would otherwise rewrite "/io?ms=200" style arguments

STACK="${STACK:-wf-rollout}"
: "${ACCOUNT:?Set ACCOUNT to the 12-digit AWS account ID the stack is deployed in}"
ACTUAL=$(aws sts get-caller-identity --query Account --output text)
[ "$ACTUAL" = "$ACCOUNT" ] || { echo "Credentials belong to account $ACTUAL, expected $ACCOUNT." >&2; exit 1; }

name=$1
seconds=$2
shift 2

output() { aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
status() { aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].StackStatus" --output text; }
log() { echo "$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ) $*" | tee -a "results/$name-events.log"; }

URL=$(output Url)
mkdir -p results
: > "results/$name-events.log"

node loadtest/run.mjs --url "$URL" --path "/io?ms=200" --rps 20 --duration "$seconds" \
  --out "results/$name-short.json" > "results/$name-short.log" 2>&1 &
node loadtest/run.mjs --url "$URL" --path "/io?ms=20000" --rps 0.5 --duration "$((seconds - 30))" \
  --out "results/$name-long.json" > "results/$name-long.log" 2>&1 &
log "load started"

sleep 60
log "update started: $*"
if [ -n "${ROLLBACK_MINUTES:-}" ]; then
  # update-stack needs every parameter: the ones that change, and the rest as "use previous value".
  params=()
  for key in $(aws cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Parameters[].ParameterKey" --output text); do
    value=""
    for pair in "$@"; do [ "${pair%%=*}" = "$key" ] && value="${pair#*=}" && found=1 && break || found=0; done
    if [ "${found:-0}" = 1 ]; then params+=("ParameterKey=$key,ParameterValue=$value"); else params+=("ParameterKey=$key,UsePreviousValue=true"); fi
  done
  aws cloudformation update-stack --stack-name "$STACK" --use-previous-template --capabilities CAPABILITY_IAM \
    --parameters "${params[@]}" \
    --rollback-configuration "RollbackTriggers=[{Arn=$(output AlarmArn),Type=AWS::CloudWatch::Alarm}],MonitoringTimeInMinutes=$ROLLBACK_MINUTES" \
    --query StackId --output text > /dev/null
  aws cloudformation wait stack-update-complete --stack-name "$STACK" 2>/dev/null || true
else
  aws cloudformation deploy --stack-name "$STACK" --template-file template.yaml --capabilities CAPABILITY_IAM \
    --no-fail-on-empty-changeset --parameter-overrides "$@" > /dev/null 2>&1 || true
fi
log "update finished: $(status)"

# Optional second update, for example the fix after a broken release:
#   THEN_AFTER=90 THEN_PARAMS="BlueLabel=v3 BlueFault=none" ./scripts/experiment.sh ...
if [ -n "${THEN_PARAMS:-}" ]; then
  sleep "${THEN_AFTER:-60}"
  log "second update started: $THEN_PARAMS"
  # shellcheck disable=SC2086
  aws cloudformation deploy --stack-name "$STACK" --template-file template.yaml --capabilities CAPABILITY_IAM \
    --no-fail-on-empty-changeset --parameter-overrides $THEN_PARAMS > /dev/null 2>&1 || true
  log "second update finished: $(status)"
fi

wait
log "load finished"
