/// Response headers that cost nothing and close common browser-side holes.
/// The API serves JSON, files and print pages; none needs to be sniffed into
/// another type, and no response needs to leak its address to other sites.
interface HeaderResponse {
  setHeader(name: string, value: string): unknown;
}

export function securityHeaders() {
  return (_request: unknown, response: HeaderResponse, next: () => void): void => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    next();
  };
}
