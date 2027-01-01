import { renderToStaticMarkup } from 'react-dom/server';

type Fragment = { content: string };
export function clientScripts(sources: string[], nonce?: string | null) {
  return renderToStaticMarkup(<>{sources.map(src =>
    <script key={src} src={src} nonce={nonce ?? undefined} defer />
  )}</>);
}

export function favicon() {
  return renderToStaticMarkup(<link rel="icon" href="/favicon.ico?v=2" type="image/x-icon" />);
}

// The history page needs the fonts before its first paint. URLs are
// versioned by the same HTTP asset pipeline as the screen scripts.
export function pageStyles({ purchases }: { purchases: boolean }) {
  return renderToStaticMarkup(purchases ? <>
    <link rel="preload" as="font" type="font/woff2" href="/brand/cyrillic.woff2" crossOrigin="" />
    <link rel="preload" as="font" type="font/woff2" href="/brand/latin.woff2" crossOrigin="" />
    <link rel="stylesheet" href="/purchases.css" />
  </> : <link rel="stylesheet" href="/style.css" />);
}

export function catalogHead({ nonce }: { nonce: string }) {
  return renderToStaticMarkup(<>
    <script nonce={nonce}>{"document.documentElement.classList.add('dc-init');setTimeout(()=>document.documentElement.classList.remove('dc-init'),4000)"}</script>
    <script src="/uiRuntime.js" nonce={nonce} defer />
    <script src="/catalogClient.js" nonce={nonce} defer />
  </>);
}

export function discountHead({ nonce, version }: { nonce: string; version: string }) {
  return renderToStaticMarkup(<>
    <link rel="stylesheet" href="/deskForm.css?v=25" />
    <script src="/uiRuntime.js" nonce={nonce} defer />
    <script src="/deskFilters.js" nonce={nonce} defer />
    <script src={'/discountAdminClient.js?v=' + version} nonce={nonce} defer />
  </>);
}

type Layout = {
  title: string; active: string; head: Fragment; header: Fragment; content: Fragment; footer: Fragment;
  pageClass?: string; mainClass?: string; embeddedHeader?: boolean;
};
export function layout({ title, active, head, header, content, footer, pageClass, mainClass, embeddedHeader }: Layout) {
  const main = renderToStaticMarkup(<main id="content" className={mainClass ?? 'wrap'}
    dangerouslySetInnerHTML={{ __html: content.content }} />);
  const skip = renderToStaticMarkup(<a className="skip" href={embeddedHeader ? "#catalog-content" : "#content"}>К содержанию</a>);
  const meta = renderToStaticMarkup(<>
    <meta charSet="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="robots" content="noindex,nofollow" /><meta name="referrer" content="same-origin" />
    <title>{title + ' · ЛигаЛап'}</title>
  </>);
  return '<!doctype html>\n' + renderToStaticMarkup(<html lang="ru">
    <head dangerouslySetInnerHTML={{ __html: meta + head.content }} />
    <body className={pageClass ?? 'll-page'} data-view={active}
      dangerouslySetInnerHTML={{ __html: skip + header.content + main + footer.content }} />
  </html>);
}
