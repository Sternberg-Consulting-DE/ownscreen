import { createHmac } from "node:crypto";

const fetchWithoutFixture = globalThis.fetch;
const origin = "https://login.microsoftonline.com";
const tenant = process.env.MICROSOFT_TENANT_ID;
const client = process.env.MICROSOFT_CLIENT_ID;
const authority = `${origin}/${tenant}/v2.0`;
const tokenEndpoint = `/${tenant}/oauth2/v2.0/token`;
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

// Preloaded only by the backend tests. MSAL processes the normal OAuth
// response, while every Microsoft request stays inside this test process.
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.origin !== origin) return fetchWithoutFixture(input, options);
  if (url.pathname === "/common/discovery/instance") {
    return Response.json({
      tenant_discovery_endpoint: `${authority}/.well-known/openid-configuration`,
      metadata: [{ preferred_network: url.hostname, preferred_cache: url.hostname, aliases: [url.hostname] }],
    });
  }
  if (url.pathname === `/${tenant}/v2.0/.well-known/openid-configuration`) {
    return Response.json({
      issuer: authority,
      authorization_endpoint: `${origin}/${tenant}/oauth2/v2.0/authorize`,
      token_endpoint: origin + tokenEndpoint,
    });
  }
  if (url.pathname === tokenEndpoint && options?.method === "POST") {
    // The test's code carries the nonce that the fixture IdP would have stored.
    const nonce = new URLSearchParams(options.body).get("code");
    const claims = encode({
      iss: authority,
      aud: client,
      sub: "microsoft-fixture",
      tid: tenant,
      nonce,
      preferred_username: "microsoft-fixture@sternberg-consulting.com",
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const unsigned = `${encode({ alg: "HS256", typ: "JWT" })}.${claims}`;
    const signature = createHmac("sha256", "test-signing-key").update(unsigned).digest("base64url");
    return Response.json({
      token_type: "Bearer",
      scope: "openid profile email",
      expires_in: 3600,
      ext_expires_in: 3600,
      access_token: "fixture-access-token",
      id_token: `${unsigned}.${signature}`,
      client_info: encode({ uid: "microsoft-fixture", utid: tenant }),
    });
  }
  throw new Error(`Unrecognized Microsoft OAuth fixture path: ${url.pathname}`);
};
