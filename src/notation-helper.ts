// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: Apache-2.0

import { execSync } from 'child_process';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { Flags } from './flags';

/**
 * See https://notaryproject.dev/docs/user-guides/tutorials/trust-policy/#create-a-trust-policy
 */
interface NotationTrustPolicyDoc {
  version: '1.0';
  trustPolicies: NotationTrustPolicy[];
}

interface NotationTrustPolicy {
  name: string;
  registryScopes: string[];
  signatureVerification: {
    level: string;
    override?: { revocation: string };
  };
  trustStores: string[];
  trustedIdentities: string[];
}

// Configuration for the Notation installation on the Lambda file system
const DEFAULT_NOTATION_INSTALLATION_PATH = '.';
const NOTATION_HOME = '/tmp/.notation';
const NOTATION_BIN = `${NOTATION_HOME}/bin/notation`;
const NOTATION_TRUST_POLICY_PATH = `${NOTATION_HOME}/trustpolicy.json`;

/**
 * Performs one-time initialization functions for Notation
 */
export function setupNotation() {
  const trustedProfiles = process.env[Flags.TRUSTED_SIGNING_PROFILES]?.trim();
  const customNotationPath = process.env[Flags.NOTATION_PATH]?.trim();

  if (!trustedProfiles && !customNotationPath) {
    throw new Error(`One of ${Flags.TRUSTED_SIGNING_PROFILES} and ${Flags.NOTATION_PATH} must be set`);
  } else if (trustedProfiles && customNotationPath) {
    throw new Error(`Flags ${Flags.TRUSTED_SIGNING_PROFILES} and ${Flags.NOTATION_PATH} cannot be used together`);
  } else if (customNotationPath) {
    validateNotationInstallation(customNotationPath);
  }

  const notationPath = customNotationPath ?? DEFAULT_NOTATION_INSTALLATION_PATH;
  if (!existsSync(NOTATION_HOME)) {
    console.info(`Copying Notation installation from ${notationPath}/.notation to /tmp/.notation`);
    execSync(`cp -r ${notationPath}/.notation ${NOTATION_HOME}`, { encoding: 'utf8' });
  }

  if (trustedProfiles) {
    setupTrustedProfiles(trustedProfiles);
  }
}

/**
 * Returns the path to the Notation executable
 */
export function getNotationPath(): string {
  return NOTATION_BIN;
}

/**
 * Checks that the provided path contains a valid Notation installation
 */
function validateNotationInstallation(notationPath: string) {
  const notationDir = `${notationPath}/.notation`;
  const expectedFilePaths = [
    notationDir,
    `${notationDir}/bin/notation`,
    `${notationDir}/trustpolicy.json`,
    `${notationDir}/truststore`,
  ];
  const missingFiles = expectedFilePaths.filter((path) => !existsSync(path));
  if (missingFiles) {
    throw new Error(`Invalid Notation installation at ${notationPath}; missing files: ${missingFiles}`);
  }
  console.debug(`Custom Notation installation at ${notationPath} is valid`);
}

/**
 * Modifies the Notation trust policy to include the provided signing profile ARNs
 */
function setupTrustedProfiles(trustedProfiles: string) {
  const profileList = trustedProfiles
    .split(',')
    .map((profile) => profile.trim())
    .filter((profile) => profile.length > 0)
    .filter((profile) => {
      if (!profile.startsWith('arn:aws:signer') && !profile.includes('signing-profiles')) {
        console.error(`"${profile}" is not a valid signing profile ARN and will be ignored`);
        return false;
      } else {
        return true;
      }
    });

  if (profileList.length === 0) {
    throw new Error('TRUSTED_SIGNING_PROFILES contains no valid profiles after parsing.');
  }

  console.info(`Configuring trust policy with trusted signing profiles: ${profileList.join(', ')}`);
  try {
    const trustPolicyContent = readFileSync(`${NOTATION_HOME}/trustpolicy.json`, 'utf8');
    const trustPolicyDoc = JSON.parse(trustPolicyContent) as NotationTrustPolicyDoc;
    if (trustPolicyDoc.trustPolicies.length > 0) {
      trustPolicyDoc.trustPolicies[0].trustedIdentities = profileList;
    } else {
      throw new Error(`Unexpected trust policy structure: ${trustPolicyDoc.trustPolicies}`);
    }

    writeFileSync(NOTATION_TRUST_POLICY_PATH, JSON.stringify(trustPolicyDoc, null, 4));
    console.debug('Trust policy updated successfully');
  } catch (error) {
    console.error('Failed to update trust policy:', error);
    throw error;
  }
}
