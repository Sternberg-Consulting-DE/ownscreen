// Sends mail through Microsoft Graph with the app registration's client credentials.
// Needs the application permission Mail.Send (admin consent) and a sender mailbox.
export function createGraphMailer({ msal, sender, fetchImpl = fetch }) {
  return async ({ to, replyTo, subject, text }) => {
    const { accessToken } = await msal.acquireTokenByClientCredential({
      scopes: ["https://graph.microsoft.com/.default"],
    });
    const address = (value) => [{ emailAddress: { address: value } }];
    const response = await fetchImpl(
      `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(sender)}/sendMail`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            subject,
            body: { contentType: "Text", content: text },
            toRecipients: address(to),
            ...(replyTo ? { replyTo: address(replyTo) } : {}),
          },
          saveToSentItems: false,
        }),
        signal: AbortSignal.timeout(15000),
      },
    );
    if (!response.ok) throw new Error(`Microsoft Graph sendMail failed with status ${response.status}`);
  };
}
