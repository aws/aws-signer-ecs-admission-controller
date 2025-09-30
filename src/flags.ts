// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

/** Set of feature flags that can be passed to the admission controller as environment variables */
export const Flags = {
  NOTATION_PATH: 'NOTATION_PATH',
  TRUSTED_SIGNING_PROFILES: 'TRUSTED_SIGNING_PROFILES',
  FAILURE_BEHAVIOR: 'FAILURE_BEHAVIOR',
};

export const FailureBehaviors = {
  LOG_ON_FAILURE: 'LOG_ON_FAILURE',
  BLOCK_ON_FAILURE: 'BLOCK_ON_FAILURE',
};
