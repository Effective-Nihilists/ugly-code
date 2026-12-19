import React from 'react';
import HomeGate from './HomeGate';

// The previous studio shell, same native/auth gate as the home route.
export default function ClassicPage(): React.ReactElement {
  return <HomeGate classic />;
}
