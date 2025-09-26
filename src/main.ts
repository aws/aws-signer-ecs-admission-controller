// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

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

/**
 * Main handler method for the Lambda request
 */
export async function handler(event: ECSEvent, context: LambdaContext) {
  // TODO Placeholder implementation
  console.debug(JSON.stringify(event, null, 2));
}
