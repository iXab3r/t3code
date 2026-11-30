import { sign as signApplication } from "@electron/osx-sign";

export default async function sign(options) {
  await signApplication({
    ...options,
    identity: process.env.T3CODE_MACOS_SELF_SIGN_IDENTITY,
    keychain: process.env.T3CODE_MACOS_SIGN_KEYCHAIN,
    identityValidation: false,
    batchCodesignCalls: true,
  });
}
