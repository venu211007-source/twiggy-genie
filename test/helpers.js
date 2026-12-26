// Starts the real app on a random port with an in-memory PGlite database.
export async function startApp() {
  delete process.env.DATABASE_URL;
  process.env.JWT_SECRET ||= 'test-secret';
  const { createApp } = await import('../src/server.js');
  const app = await createApp();
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, body, token) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const evalUser = async (profile) => (await call('POST', '/api/eval/token', profile)).body.token;
  return { base, call, evalUser, close: () => new Promise((r) => server.close(r)) };
}
