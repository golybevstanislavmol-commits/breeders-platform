import { renderToStaticMarkup } from 'react-dom/server';

type Thumbnail = { src: string | null; eager?: boolean };

export function ProductThumb({ src, eager }: Thumbnail) {
  return <span className="shop-thumb">{src
    ? <img src={src} loading={eager ? 'eager' : 'lazy'} referrerPolicy="no-referrer" alt=""
        decoding="async" fetchPriority={eager ? 'high' : undefined} />
    : <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
        <path d="M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5" />
      </svg>}
  </span>;
}

export function productThumb(props: Thumbnail) {
  return renderToStaticMarkup(<ProductThumb {...props} />);
}
