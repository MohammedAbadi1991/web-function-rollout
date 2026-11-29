# web-function-rollout

Release an AWS Lambda Web Function with CloudFormation so that a broken release takes itself back.

A Web Function revision becomes Active whether or not its server can start. A stack update that releases a crashing revision ends in `UPDATE_COMPLETE` while every request returns `502`.

The article that explains the tests and the results: [A Broken Lambda Web Function Release Deploys Green: Measuring It, Then Rolling It Back Automatically](https://builder.aws.com/content/3MmKq2DtI4kSLc67neUmZmybG3U/a-broken-lambda-web-function-release-deploys-green-measuring-it-then-rolling-it-back-automatically).

This repository contains:

- `template.yaml`: a Web Function with two revision slots (blue and green), an endpoint that splits traffic by weight, and a 5xx alarm to use as a CloudFormation rollback trigger.
- `app/`: a small Node.js HTTP server with no dependencies, which can be told to crash on start (`FAULT=crash`) or fail in the handler (`FAULT=error500`).
- `loadtest/`: a load generator that records every request, and a script that turns a run into a timeline.
- `scripts/`: setup, one-command experiments, pricing from CloudWatch metrics, and clean-up.
- `results/`: the raw result files of the runs described below.

## What the tests showed

All runs: November 29, 2026, US East (N. Virginia), 20 short requests per second plus one 20-second request every 2 seconds.

| Test | Release | Short requests that failed | Final stack status |
|---|---|---|---|
| e1-switch | healthy revision replaces the only one | 0 of 4,800 | UPDATE_COMPLETE |
| e2-canary | healthy revision as a 10% canary | 0 of 6,000 (canary share 10.29%) | UPDATE_COMPLETE |
| e3-broken | crashing revision replaces the only one | 2,647 in 140 s, until a manual fix | UPDATE_COMPLETE |
| e4-guarded | crashing revision, 10% canary, rollback trigger | 187 in 102 s, rolled back automatically | UPDATE_ROLLBACK_COMPLETE |
| e5-single-guarded | crashing revision replaces the only one, rollback trigger | 1,071 in 57 s, rolled back automatically | UPDATE_ROLLBACK_COMPLETE |
| e6-while-alarm | healthy canary released while the alarm was still in ALARM | 0 of 3,000 (rolled back after 1 second) | UPDATE_ROLLBACK_COMPLETE |
| e7-promote | healthy canary promoted from 10% to 100% | 0 of 4,200 | UPDATE_COMPLETE |
| e8-error500 | revision that starts but answers 500, 10% canary, rollback trigger | 176 in 88 s, rolled back automatically | UPDATE_ROLLBACK_COMPLETE |

## Requirements

- An AWS account and a Region that has Lambda Web Functions.
- AWS CLI v2 with credentials. The `aws lambda-web` commands are not needed.
- Node.js 22 or later.
- Bash. On Windows, Git Bash works.

## Deploy

```bash
export AWS_DEFAULT_REGION=us-east-1
ACCOUNT=111122223333 ./scripts/setup.sh
```

Every script takes the account ID you intend to use in `ACCOUNT` and stops if your credentials belong to a different account.

`setup.sh` creates a versioned code bucket (`bucket.yaml`), uploads the app, deploys `template.yaml` with version `v1` in the blue slot, and prints the endpoint URL and the package's S3 object version.

## Run a test

```bash
# Replace a healthy revision under load
ACCOUNT=111122223333 ./scripts/experiment.sh e1-switch 240 BlueLabel=v2

# A crashing revision as a 10% canary, with the alarm as a rollback trigger
ACCOUNT=111122223333 ROLLBACK_MINUTES=3 ./scripts/experiment.sh e4-guarded 330 \
  GreenCodeVersion=<object-version> GreenLabel=v3 GreenFault=crash BlueWeight=90 GreenWeight=10

# Timeline of a run: events, outcomes, and counts in 10-second steps
node loadtest/timeline.mjs e4-guarded
```

`experiment.sh <name> <seconds> <Parameter=Value>...` starts the load, waits 60 seconds, updates the stack with the parameters, and writes `results/<name>-short.json`, `results/<name>-long.json` and `results/<name>-events.log`.

## Release with the guard, without the test harness

```bash
aws cloudformation update-stack --stack-name wf-rollout --use-previous-template \
  --capabilities CAPABILITY_IAM \
  --parameters ParameterKey=GreenCodeVersion,ParameterValue=<object-version> \
               ParameterKey=GreenLabel,ParameterValue=v2 \
               ParameterKey=BlueWeight,ParameterValue=90 \
               ParameterKey=GreenWeight,ParameterValue=10 \
               ParameterKey=CodeBucket,UsePreviousValue=true \
               ParameterKey=CodeKey,UsePreviousValue=true \
               ParameterKey=BlueCodeVersion,UsePreviousValue=true \
               ParameterKey=BlueLabel,UsePreviousValue=true \
               ParameterKey=BlueFault,UsePreviousValue=true \
               ParameterKey=GreenFault,UsePreviousValue=true \
               ParameterKey=ErrorThreshold,UsePreviousValue=true \
               ParameterKey=MaxEnvironments,UsePreviousValue=true \
               ParameterKey=RateLimit,UsePreviousValue=true \
  --rollback-configuration \
    "RollbackTriggers=[{Arn=<alarm-arn>,Type=AWS::CloudWatch::Alarm}],MonitoringTimeInMinutes=3"
```

CloudFormation stores the rollback configuration on the stack and applies it to later updates, including plain `aws cloudformation deploy`.

## Things to know

- Weights must add up to 100, and an endpoint takes at most two revisions.
- The alarm counts 5xx responses for the whole endpoint. Web Function metrics have no revision dimension.
- After a rollback the alarm stayed in ALARM for about seven and a half minutes after the last error, and CloudFormation rolled back every update started in that window. Check the alarm state before you release again.
- The test endpoint uses `ApplicationManaged` authentication and answers anyone. `MaxEnvironments` and `RateLimit` cap the cost. Use `IamAuth` for anything real.
- On Windows, Git Bash rewrites arguments that start with `/`. The scripts set `MSYS_NO_PATHCONV=1`; do the same if you call `loadtest/run.mjs` yourself.

## Cost

One CloudWatch alarm, $0.10 a month. All eight test runs together cost about 2 cents of Lambda usage (`node scripts/cost.mjs --start <time> --end <time> wf-rollout`).

## Clean up

```bash
ACCOUNT=111122223333 ./scripts/destroy.sh
```

Deletes the stack, the log groups Lambda created, every object version in the code bucket, and the bucket stack.

## License

MIT
