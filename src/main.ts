// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ECSClient, DescribeTaskDefinitionCommand, DescribeServiceRevisionsCommand } from '@aws-sdk/client-ecs';
import { execSync, SpawnSyncReturns } from 'child_process';
import { fetchEcrCredentials, getCachedEcrCredentials } from './ecr-helper';
import { setupNotation, getNotationPath } from './notation-helper';
import { Flags, FailureBehaviors } from './flags';

/** Container image descriptor */
interface ContainerImage {
  name: string;
  imageUrl: string;
}

/** Result of a validation operation on a single image */
interface ValidationResult {
  image: ContainerImage;
  success: boolean;
  errorDetails?: string;
}

/** Event received from ECS as part of the deployment hook call */
interface ECSEvent {
  executionDetails: {
    serviceArn: string;
    targetServiceRevisionArn: string;
  };
}

interface LambdaContext {
  // Unused
}

// ECR private registry format: {account-id}.dkr.ecr.{region}.amazonaws.com
const ECR_PRIVATE_REGISTRY_PATTERN = /^\d{12}\.dkr\.ecr\.[a-z0-9-]+\.amazonaws\.com/;

const failureBehavior = process.env[Flags.FAILURE_BEHAVIOR] || FailureBehaviors.BLOCK_ON_FAILURE;

const ecsClient = new ECSClient();

/**
 * Performs one-time initialization functions
 */
function setup() {
  // Set up the Notation installation based on feature flags
  setupNotation();

  // Validation for other feature flags
  if (failureBehavior !== FailureBehaviors.LOG_ON_FAILURE && failureBehavior !== FailureBehaviors.BLOCK_ON_FAILURE) {
    throw new Error(`${Flags.FAILURE_BEHAVIOR} flag has invalid value: ${failureBehavior}`);
  } else {
    console.debug(`Using verification failure mode: ${failureBehavior}`);
  }
}
setup();

/**
 * Main handler method for the Lambda request
 */
export async function handler(event: ECSEvent, context: LambdaContext) {
  console.debug(JSON.stringify(event, null, 2));

  if (!event?.executionDetails?.targetServiceRevisionArn) {
    const errorMessage = `Event is missing required attribute 'targetServiceRevisionArn'`;
    console.error(errorMessage);
    throw new Error(errorMessage);
  }

  // Get the list of images to be deployed from the ECS deployment event
  const imageDetails = await getImageDetails(event.executionDetails.targetServiceRevisionArn);

  // Call Notation to verify the images and send a response to ECS based on the result
  try {
    const verificationResult = await validateContainerImages(imageDetails);
    if (verificationResult.failedValidation.length > 0) {
      console.warn(`One or more images failed verification. Failure behavior of ${failureBehavior} will be triggered.`);

      if (failureBehavior === FailureBehaviors.BLOCK_ON_FAILURE) {
        console.info('Sending hookStatus FAILED back to ECS');
        return { hookStatus: 'FAILED' };
      } else {
        // failureBehavior is LOG_ON_FAILURE - fall through to success case
      }
    }

    console.info('Sending hookStatus SUCCEEDED back to ECS');
    return { hookStatus: 'SUCCEEDED' };
  } catch (e) {
    console.error('Encountered an error during verification', e);
    throw e;
  }
}

function getRegistryFromImageUrl(imageUrl: string): string {
  const parts = imageUrl.split('/');
  if (parts.length === 1) {
    // Special case: images without an explicit registry are assumed to be part of docker.io
    // Note that this registry is unsupported by the default Notation installation
    return 'docker.io';
  } else {
    // Handle format: registry/repository:tag or registry/repository@digest
    return parts[0];
  }
}

async function getImageDetails(serviceRevisionArn: string) {
  console.info(`Retrieving Service Revision details for ${serviceRevisionArn}`);
  try {
    let taskDefinitionArn: string;
    const describeServiceRevisionsResponse = await ecsClient.send(
      new DescribeServiceRevisionsCommand({
        serviceRevisionArns: [serviceRevisionArn],
      })
    );
    taskDefinitionArn = describeServiceRevisionsResponse.serviceRevisions?.[0]?.taskDefinition ?? '';

    console.info(`Retrieving Task Definition from ${taskDefinitionArn}`);
    const containerImageList: ContainerImage[] = [];
    const response = await ecsClient.send(
      new DescribeTaskDefinitionCommand({
        taskDefinition: taskDefinitionArn,
      })
    );

    const containerDefinitions = response.taskDefinition?.containerDefinitions ?? [];
    console.info(`Retrieved ${containerDefinitions.length} containers in task definition`);

    for (const container of containerDefinitions) {
      if (container.name && container.image) {
        containerImageList.push({
          name: container.name,
          imageUrl: container.image,
        });
      } else {
        console.error(`Error reading container definition from service revision: ${container}`);
      }
    }

    return containerImageList;
  } catch (e) {
    console.error('Encountered an error fetching image details from ECS', e);
    throw e;
  }
}

interface ValidationResult {
  image: ContainerImage;
  success: boolean;
  errorDetails?: string;
}

async function validateContainerImages(containerImageList: ContainerImage[]) {
  const results: ValidationResult[] = [];

  for (const image of containerImageList) {
    console.info(`Verifying image: ${image.imageUrl}`);

    try {
      const registry = getRegistryFromImageUrl(image.imageUrl);
      const isEcrPrivateImage = ECR_PRIVATE_REGISTRY_PATTERN.test(registry);

      // The default Notation installation only supports checking ECR signatures, so unless a custom installation was
      // provided, any non-ECR images must be treated as failing validation.
      if (!isEcrPrivateImage && !process.env[Flags.NOTATION_PATH]) {
        const errorMessage = `Unsupported registry: ${registry}. Only ECR private registries are supported.`;
        console.info(`Verification failed for ${image.imageUrl}: ${errorMessage}`);

        results.push({
          image,
          success: false,
          errorDetails: errorMessage,
        });
        continue;
      }

      // Build Notation verify command, adding ECR credentials if available
      let verifyCmd = `cd /tmp/ && ${getNotationPath()} verify "${image.imageUrl}" -v`;
      if (isEcrPrivateImage) {
        let credentials = getCachedEcrCredentials(registry);
        if (!credentials) {
          await fetchEcrCredentials(registry);
          credentials = getCachedEcrCredentials(registry)!;
        }
        verifyCmd += ` --username "${credentials.username}" --password "${credentials.password}"`;
      }

      // Execute verification
      const output = execSync(verifyCmd, { encoding: 'utf8' });
      console.info(`Verification successful for ${image.imageUrl}: ${output.trim()}`);

      results.push({ image, success: true });
    } catch (e: any) {
      const execError = e as SpawnSyncReturns<string>;
      const errorMessage = execError.stderr;
      if (errorMessage.includes(`signature verification failed`)
            // Verification failures from the Signer plugin are difficult to distinguish just from the message
            && !errorMessage.includes('GetRevocationStatus call failed with error')) {
        // This indicates that Notation successfully completed the verification operation, but the image is not trusted. This
        // could be because it isn't signed, because the signature is invalid, or because the signing profile used is not
        // included in the trust policy.
        console.info(`Verification failed for ${image.imageUrl}`);

        results.push({
          image,
          success: false,
          errorDetails: errorMessage,
        });
      } else {
        // Notation threw an unexpected error. This could be due to a variety of issues, such as a misconfigured Notation installation
        // or missing IAM permissions to call AWS Signer. We want these errors to be surfaced so they can be fixed.
        console.error(`Encountered unexpected error when attempting to verify ${image.imageUrl}; message is: ${execError.stderr}`);
        throw e;
      }
    }
  }

  // Sort results into expected structure
  const passedValidation = results
    .filter((r) => r.success)
    .map((r) => ({
      image: r.image,
    }));
  const failedValidation = results
    .filter((r) => !r.success)
    .map((r) => ({
      image: r.image,
      errorDetails: r.errorDetails,
    }));

  return {
    passedValidation,
    failedValidation,
  };
}
