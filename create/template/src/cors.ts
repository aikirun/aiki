const DASHBOARD_CORS_HEADERS = {
  "Access-Control-Allow-Origin": "http://localhost:9851",
  "Access-Control-Allow-Methods": "GET, POST",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Credentials": "true",
};

export function withDashboardCorsHeaders(
  handler: (request: Request) => Promise<Response>
) {
  return async (request: Request): Promise<Response> => {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: DASHBOARD_CORS_HEADERS,
      });
    }
    const response = await handler(request);
    for (const [key, value] of Object.entries(DASHBOARD_CORS_HEADERS)) {
      response.headers.set(key, value);
    }
    return response;
  };
}
