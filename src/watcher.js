function defaultSleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function signatureOf(entries) {
  if (!entries || entries.length === 0) return 'FREE';
  return entries
    .map((e) => `${e.pid}:${e.process}:${e.cwd}`)
    .sort()
    .join('|');
}

/**
 * Watch a TCP port and invoke onEvent whenever its occupancy state changes.
 */
export async function watchPort(port, options = {}, provider) {
  const {
    intervalMs = 1000,
    signal = null,
    maxChecks = Infinity,
    sleep = defaultSleep,
    now = () => new Date(),
    onEvent = () => {},
  } = options;

  let prevSig = null;
  let checks = 0;

  while (!signal?.aborted && checks < maxChecks) {
    const entries = await provider.listListening({ ports: [port] });
    const sig = signatureOf(entries);
    checks += 1;

    if (sig !== prevSig) {
      const state = entries.length > 0 ? 'occupied' : 'freed';
      onEvent({
        timestamp: now().toISOString(),
        port,
        state,
        entries,
      });
      prevSig = sig;
    }

    if (signal?.aborted || checks >= maxChecks) break;
    await sleep(intervalMs, signal);
  }
}
