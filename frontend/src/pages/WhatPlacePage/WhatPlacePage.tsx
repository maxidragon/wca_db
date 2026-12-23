import WhatPlace from "./WhatPlace";

const WhatPlacePage = () => (
  <div className="mx-auto max-w-5xl p-4">
    <h2 className="mb-1 text-2xl font-bold">What place would I be if…</h2>
    <p className="mb-6 text-sm text-gray-500">
      The place a result would take in the current official rankings. With a WCA ID it also
      covers that competitor's continent and country.
    </p>
    <WhatPlace />
  </div>
);

export default WhatPlacePage;
