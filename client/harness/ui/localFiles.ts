// Whether file links on this page point at this computer's own files. Desktop pages
// provide true; the default is false, so a phone page (or one that forgot) can never
// start a language server. Popups mount outside the page's tree, so whoever opens one
// that shows file links passes the value on.
import React from 'react';

export const LocalFilesContext = React.createContext(false);
