import type { Metadata } from 'next';
import { API_LIMIT } from '@/lib/api';
import { openApi } from '@/lib/openapi';
import { accounts, siteUrl } from '@/lib/server';

export const metadata: Metadata = { title: 'API and data' };

export default function ApiDocs() {
  const site = siteUrl();
  const { paths } = openApi(site);
  return (
    <>
      <h1>API and data</h1>
      <p>The API is read-only, needs no key and allows {API_LIMIT} requests a minute. The full description is in <a href="/api/v1/openapi.json">OpenAPI format</a>. You may use the data for anything. Credit is welcome.</p>
      <div className="scroll">
        <table>
          <thead><tr><th scope="col">Path</th><th scope="col">Returns</th></tr></thead>
          <tbody>{Object.entries(paths).map(([p, v]) => <tr key={p}><th scope="row"><code>/api/v1{p}</code></th><td>{v.get.summary}</td></tr>)}</tbody>
        </table>
      </div>
      <pre tabIndex={0}><code>{`curl "${site}/api/v1/contracts?network=mainnet&kind=zk&limit=10"`}</code></pre>
      <p>Lists come in pages. Send the <code>next</code> value back as <code>cursor</code> until it is null.</p>
      <p>Every check has a <code>status</code> of <code>proven</code>, <code>claimed</code>, <code>unknown</code> or <code>not-applicable</code>. Please do not turn an unknown into a pass or a failure.</p>
      {accounts() && <>
      <h2 id="webhooks">Webhooks</h2>
      <p>We send a JSON <code>POST</code> when a watched contract changes, and try up to 8 times. Answer with any 2xx status within 10 seconds. The same <code>id</code> can arrive twice.</p>
      <p>Check the <code>x-vkscope-signature</code> header before you trust a message. Its form is <code>t=time,v1=signature</code>. The signature is the HMAC-SHA256 of the time, a dot and the raw body, with your secret as the key.</p>
      <pre tabIndex={0}><code>{`import { createHmac, timingSafeEqual } from 'node:crypto';

function check(secret, header, rawBody) {
  const [, time, signature] = /^t=(\\d+),v1=([0-9a-f]{64})$/.exec(header) ?? [];
  if (!time || Math.abs(Date.now() / 1000 - time) > 300) return false;
  const want = createHmac('sha256', secret).update(time + '.' + rawBody).digest();
  return timingSafeEqual(want, Buffer.from(signature, 'hex'));
}`}</code></pre>
      </>}
    </>
  );
} // prettier-ignore
