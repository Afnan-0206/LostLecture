import React from 'react';
import {FileText,ShieldCheck} from 'lucide-react';
import ResourceAccessButton from './ResourceAccessButton';

// No third-party iframe or automatic document-viewer fetch. Local attachments
// use the authenticated download route; external references open on click only.
export default function DocumentViewer({resource}) {
  const available=resource?.downloadAvailable!==false && resource?.resourceUrl;
  const privateFile=resource?.resourceUrl?.startsWith('/uploads/');
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-6 sm:p-8 min-h-48 flex flex-col items-start justify-center gap-4">
      <div className="w-11 h-11 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center"><FileText className="w-5 h-5"/></div>
      <div>
        <h3 className="text-base font-semibold text-slate-900">{resource?.title || 'Lecture document'}</h3>
        <p className="mt-1 text-sm text-slate-600 max-w-xl">
          {!available ? (resource?.downloadMessage || 'This document is currently unavailable.') : privateFile
            ? 'Download this file through the library. Private files are never sent to a third-party document viewer.'
            : 'Open the original reference when you are ready. This page does not automatically load external documents.'}
        </p>
      </div>
      {available && <ResourceAccessButton resource={resource}/>}
      {privateFile && <span className="inline-flex items-center gap-1.5 text-xs text-slate-500"><ShieldCheck className="w-4 h-4"/>Moderation-aware file access</span>}
    </section>
  );
}
