// GIVEN to every implementation, counted for none: how the business already recognises an agent it trusts. DEMONSTRATION ONLY (a shared header, as in
// examples/unified-operations); a real site verifies RFC 9421 signatures.
export const agentOf = (header: string | null | undefined): string | null => (header === 'trusted-demo-agent' ? 'demo-agent.example' : null);
