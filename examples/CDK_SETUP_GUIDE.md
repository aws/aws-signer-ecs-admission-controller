# Setting Up ECS Admission Controller with AWS CDK

This guide demonstrates how to deploy the AWS Signer Admission Controller for ECS using AWS CDK (Cloud Development Kit). The admission controller acts as a deployment lifecycle hook that verifies container image signatures before allowing ECS tasks to start.

## Prerequisites

- AWS CDK installed and configured
- Node.js runtime
- An AWS account with appropriate permissions
- The admission controller Lambda function code (packaged as a zip file)
- Container images signed with AWS Signer (optional, for testing)

## Overview

The setup involves:
1. Creating a VPC and ECS cluster
2. Deploying the admission controller Lambda function
3. Configuring an ECS service with the admission controller as a lifecycle hook

## Step 1: Import Required CDK Libraries

```typescript
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import {
  DeploymentLifecycleLambdaTarget,
  DeploymentLifecycleStage,
  LogDriver,
  RepositoryImage,
  VersionConsistency,
} from 'aws-cdk-lib/aws-ecs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
```

## Step 2: Create VPC and ECS Cluster

First, set up the networking infrastructure and ECS cluster:

```typescript
// Create VPC with public and private subnets
const vpc = new ec2.Vpc(this, 'Vpc', {
  maxAzs: 2,
  natGateways: 2,
  subnetConfiguration: [
    {
      cidrMask: 24,
      name: 'Public',
      subnetType: ec2.SubnetType.PUBLIC,
    },
    {
      cidrMask: 24,
      name: 'Private',
      subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
    },
  ],
});

// Optional: Add VPC Flow Logs for security monitoring
vpc.addFlowLog('FlowLogs', {
  destination: ec2.FlowLogDestination.toCloudWatchLogs(),
  trafficType: ec2.FlowLogTrafficType.REJECT,
});

// Create ECS Cluster with Fargate support
const cluster = new ecs.Cluster(this, 'ECSCluster', {
  vpc,
  enableFargateCapacityProviders: true,
});
```

## Step 3: Configure CloudWatch Logging

Set up log groups for both the ECS tasks and the admission controller Lambda:

```typescript
// Log group for ECS tasks
const ecsLogGroup = new logs.LogGroup(this, 'ECSLogGroup', {
  logGroupName: `/aws/ecs/service/${this.stackName}`,
  retention: logs.RetentionDays.ONE_WEEK,
  removalPolicy: cdk.RemovalPolicy.DESTROY,
});

// Log group for admission controller Lambda
const admissionFunctionName = 'ECSACStack-admissionFunction';
const admissionFunctionLogGroup = new logs.LogGroup(this, 'AdmissionFunctionLogGroup', {
  logGroupName: `/aws/lambda/${admissionFunctionName}`,
  removalPolicy: cdk.RemovalPolicy.DESTROY,
  retention: logs.RetentionDays.ONE_WEEK,
});
```

## Step 4: Create IAM Roles

### ECS Task Execution Role

This role allows ECS to pull container images and write logs:

```typescript
const ecsTaskExecutionRole = new iam.Role(this, 'ECSTaskExecutionRole', {
  assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
  managedPolicies: [
    iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy')
  ],
});

ecsTaskExecutionRole.addToPolicy(
  new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
    resources: [ecsLogGroup.logGroupArn],
  })
);
```

### Admission Controller Lambda Role

This role grants the Lambda function permissions to verify image signatures:

```typescript
const admissionFunctionRole = new iam.Role(this, 'AdmissionFunctionRole', {
  assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
});

// CloudWatch Logs permissions
admissionFunctionRole.addToPolicy(
  new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
    resources: [admissionFunctionLogGroup.logGroupArn],
  })
);

// ECS describe permissions
admissionFunctionRole.addToPolicy(
  new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: ['ecs:Describe*'],
    resources: ['*'],
  })
);

// ECR and Signer permissions for image verification
admissionFunctionRole.addToPolicy(
  new iam.PolicyStatement({
    effect: iam.Effect.ALLOW,
    actions: [
      'ecr:GetAuthorizationToken',
      'ecr:BatchGetImage',
      'ecr:BatchCheckLayerAvailability',
      'ecr:GetDownloadUrlForLayer',
      'signer:GetRevocationStatus',
    ],
    resources: ['*'],
  })
);
```

## Step 5: Deploy the Admission Controller Lambda

Create the Lambda function that will verify image signatures:

```typescript
const admissionFunction = new lambda.Function(this, 'AdmissionFunction', {
  code: lambda.Code.fromAsset('path/to/admission-controller-lambda.zip'),
  handler: 'main.handler',
  runtime: lambda.Runtime.NODEJS_22_X,
  timeout: cdk.Duration.minutes(3),
  memorySize: 128,
  environment: {
    POWERTOOLS_SERVICE_NAME: 'ECS_ADMISSION_FUNCTION',
    // Comma-separated list of trusted AWS Signer profile ARNs
    TRUSTED_SIGNING_PROFILES: 'arn:aws:signer:us-east-1:123456789012:/signing-profiles/MyProfile',
    // BLOCK_ON_FAILURE: Prevent deployment of unsigned images
    // LOG_ON_FAILURE: Log warnings but allow deployment
    FAILURE_BEHAVIOR: 'BLOCK_ON_FAILURE',
  },
  functionName: admissionFunctionName,
  role: admissionFunctionRole,
  logGroup: admissionFunctionLogGroup,
});
```

### Configuration Options

- **TRUSTED_SIGNING_PROFILES**: Comma-separated list of AWS Signer profile ARNs that are trusted to sign images
- **FAILURE_BEHAVIOR**: 
  - `BLOCK_ON_FAILURE`: Deployment will be blocked if signature verification fails
  - `LOG_ON_FAILURE`: Failures are logged but deployment proceeds (useful for testing)
- **NOTATION_PATH**: (Optional) Path to custom Notation installation for non-ECR registries

## Step 6: Create ECS Task Definition

Define the containerized application that will run on ECS:

```typescript
const taskDefinition = new ecs.FargateTaskDefinition(this, 'ECSTaskDef', {
  executionRole: ecsTaskExecutionRole,
  cpu: 512,
  memoryLimitMiB: 1024,
});

taskDefinition.addContainer('SampleApp', {
  // Use your container image URL here
  image: new RepositoryImage('123456789012.dkr.ecr.us-east-1.amazonaws.com/my-app:latest'),
  // Enable version consistency to ensure signature verification
  versionConsistency: VersionConsistency.ENABLED,
  portMappings: [
    {
      containerPort: 8080,
    },
  ],
  logging: LogDriver.awsLogs({
    logGroup: ecsLogGroup,
    streamPrefix: 'app',
  }),
});
```

**Important**: Set `versionConsistency: VersionConsistency.ENABLED` to ensure that ECS uses the exact image digest specified, which is required for signature verification.

## Step 7: Create ECS Service with Admission Controller Hook

Finally, create the ECS service and attach the admission controller as a lifecycle hook:

```typescript
// Configure the admission controller as a deployment lifecycle hook
const admissionControllerTarget = new DeploymentLifecycleLambdaTarget(
  admissionFunction,
  'AdmissionControllerTarget',
  {
    // PRE_SCALE_UP: Verify signatures before starting new tasks
    lifecycleStages: [DeploymentLifecycleStage.PRE_SCALE_UP],
  }
);

// Create the ECS service with the lifecycle hook
const service = new ecs.FargateService(this, 'SampleService', {
  serviceName: 'MySecureService',
  cluster,
  taskDefinition,
  vpcSubnets: vpc,
  minHealthyPercent: 100,
  lifecycleHooks: [admissionControllerTarget],
});
```

The `PRE_SCALE_UP` lifecycle stage ensures that the admission controller validates image signatures before ECS starts any new tasks during deployment.

## Complete Example

Here's the full CDK stack definition:

```typescript
export class ECSAdmissionControllerStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // VPC and Cluster
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 2,
    });

    const cluster = new ecs.Cluster(this, 'ECSCluster', {
      vpc,
      enableFargateCapacityProviders: true,
    });

    // Logging
    const ecsLogGroup = new logs.LogGroup(this, 'ECSLogGroup', {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const admissionFunctionLogGroup = new logs.LogGroup(this, 'AdmissionFunctionLogGroup', {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // IAM Roles
    const ecsTaskExecutionRole = new iam.Role(this, 'ECSTaskExecutionRole', {
      assumedBy: new iam.ServicePrincipal('ecs-tasks.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonECSTaskExecutionRolePolicy')
      ],
    });

    const admissionFunctionRole = new iam.Role(this, 'AdmissionFunctionRole', {
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
    });

    admissionFunctionRole.addToPolicy(
      new iam.PolicyStatement({
        actions: [
          'logs:CreateLogStream',
          'logs:PutLogEvents',
          'ecs:Describe*',
          'ecr:GetAuthorizationToken',
          'ecr:BatchGetImage',
          'ecr:BatchCheckLayerAvailability',
          'ecr:GetDownloadUrlForLayer',
          'signer:GetRevocationStatus',
        ],
        resources: ['*'],
      })
    );

    // Admission Controller Lambda
    const admissionFunction = new lambda.Function(this, 'AdmissionFunction', {
      code: lambda.Code.fromAsset('path/to/admission-controller-lambda.zip'),
      handler: 'main.handler',
      runtime: lambda.Runtime.NODEJS_22_X,
      timeout: cdk.Duration.minutes(3),
      environment: {
        TRUSTED_SIGNING_PROFILES: 'arn:aws:signer:us-east-1:123456789012:/signing-profiles/MyProfile',
        FAILURE_BEHAVIOR: 'BLOCK_ON_FAILURE',
      },
      role: admissionFunctionRole,
      logGroup: admissionFunctionLogGroup,
    });

    // Task Definition
    const taskDefinition = new ecs.FargateTaskDefinition(this, 'TaskDef', {
      executionRole: ecsTaskExecutionRole,
      cpu: 512,
      memoryLimitMiB: 1024,
    });

    taskDefinition.addContainer('App', {
      image: new RepositoryImage('123456789012.dkr.ecr.us-east-1.amazonaws.com/my-app:latest'),
      versionConsistency: VersionConsistency.ENABLED,
      logging: LogDriver.awsLogs({ logGroup: ecsLogGroup, streamPrefix: 'app' }),
    });

    // ECS Service with Admission Controller
    const admissionControllerTarget = new DeploymentLifecycleLambdaTarget(
      admissionFunction,
      'AdmissionControllerTarget',
      { lifecycleStages: [DeploymentLifecycleStage.PRE_SCALE_UP] }
    );

    new ecs.FargateService(this, 'Service', {
      cluster,
      taskDefinition,
      lifecycleHooks: [admissionControllerTarget],
    });
  }
}
```

## Deployment

Deploy the stack using the CDK CLI:

```bash
cdk deploy
```

## Testing

To test the admission controller:

1. **With signed images**: Deploy a task with an image signed by a trusted AWS Signer profile. The deployment should succeed.

2. **With unsigned images**: Deploy a task with an unsigned image. If `FAILURE_BEHAVIOR` is set to `BLOCK_ON_FAILURE`, the deployment will be blocked.

3. **Check logs**: Review the CloudWatch logs for the admission controller Lambda to see verification results.

## Troubleshooting

- **Deployment timeouts**: CloudFormation waits for ECS services to stabilize. If the admission controller blocks deployment, it may take several minutes for CloudFormation to detect the failure and roll back.

- **Permission errors**: Ensure the Lambda role has permissions to access ECR and AWS Signer APIs.

- **Signature verification failures**: Check that the `TRUSTED_SIGNING_PROFILES` environment variable contains the correct ARN(s) and that images are properly signed.

## Additional Resources

- [AWS Signer Documentation](https://docs.aws.amazon.com/signer/)
- [ECS Deployment Lifecycle Hooks](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/deployment-circuit-breaker.html)
- [Notation Project](https://github.com/notaryproject/notation)
