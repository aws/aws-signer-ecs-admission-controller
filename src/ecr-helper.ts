// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { ECRClient, GetAuthorizationTokenCommand } from '@aws-sdk/client-ecr';

/** Credentials used to access an image repository */
interface RegistryCredentials {
  username: string;
  password: string;
  expiresAt: number;
}

/** Helper class for caching ECR registry credentials in memory */
class EcrCredentialsCache {
  // ECR creds are valid for up to 12 hrs
  private static CREDENTIAL_TTL_MS = 6 * 60 * 60 * 1000; // 6 hrs
  private credentialCache = new Map<string, RegistryCredentials>();

  get(registry: string) {
    const cachedValue = this.credentialCache.get(registry);
    if (cachedValue) {
      if (Date.now() < cachedValue.expiresAt) {
        return cachedValue;
      } else {
        this.credentialCache.delete(registry);
      }
    }
    return undefined;
  }

  set(registry: string, username: string, password: string) {
    this.credentialCache.set(registry, {
      username,
      password,
      expiresAt: Date.now() + EcrCredentialsCache.CREDENTIAL_TTL_MS,
    });
  }
}

const ecrClient = new ECRClient();
const ecrCredentialsCache = new EcrCredentialsCache();

export async function fetchEcrCredentials(registryUrl: string) {
  try {
    console.info(`Fetching credentials for ECR registry: ${registryUrl}`);

    const ecrRegistryId = registryUrl.split('.')[0];
    const response = await ecrClient.send(
      new GetAuthorizationTokenCommand({
        registryIds: [ecrRegistryId],
      })
    );
    const authData = response.authorizationData?.[0];
    if (!authData?.authorizationToken) {
      throw new Error(`Failed to get ECR authorization token for registry ${registryUrl}`);
    }

    // Decode the authorization token to make it usable by Notation
    const token = Buffer.from(authData.authorizationToken, 'base64').toString('utf-8');
    const [username, password] = token.split(':');
    ecrCredentialsCache.set(registryUrl, username, password);

    console.debug(`Successfully authenticated to ECR registry: ${registryUrl}`);
    return ecrCredentialsCache.get(registryUrl)!;
  } catch (error) {
    throw new Error(`Failed to authenticate to ECR registry ${registryUrl}`, { cause: error });
  }
}

export function getCachedEcrCredentials(registry: string) {
  return ecrCredentialsCache.get(registry);
}
