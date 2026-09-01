const API_TOKEN_RE = /^nori_([a-z0-9]+(?:-[a-z0-9]+)*)_([a-f0-9]{64})$/;

export const isValidApiToken = (token: string): boolean => API_TOKEN_RE.test(token);

export const extractOrgIdFromApiToken = (token: string): string | null => {
  const match = API_TOKEN_RE.exec(token);
  return match?.[1] ?? null;
};
