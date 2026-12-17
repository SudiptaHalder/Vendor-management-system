// Secret for signing and checking login tokens. There used to be a built-in
// fallback ('dev-secret-key') - if JWT_SECRET was ever missing, anyone could
// sign their own admin token with it. Now a missing secret fails loudly.
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET is missing or too short (needs 32+ characters) - set it in the API environment');
  }
  return secret;
}
