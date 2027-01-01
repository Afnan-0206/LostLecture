import React,{useState} from 'react';
import {Download,ExternalLink,LockKeyhole} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '../../services/api';
import {InteractiveHoverButton} from '../ui/interactive-hover-button';

export default function ResourceAccessButton({resource,onOpen,variant='primary',size='sm'}) {
  const [busy,setBusy]=useState(false);
  const url=resource?.resourceUrl || '';
  const local=/^\/uploads\/[A-Za-z0-9_-]+\.(pdf|docx?|pptx?|txt|zip)$/i.test(url);
  let external=false;
  try {external=['http:','https:'].includes(new URL(url).protocol);} catch {}
  const available=resource?.downloadAvailable!==false && !!url && (local||external);
  const handle=async()=>{
    if (!available || busy) return;
    if (external) {
      window.open(url,'_blank','noopener,noreferrer');
      onOpen?.();
      return;
    }
    try {
      setBusy(true);
      // The existing authenticated API client carries the user's request token.
      // Do not navigate to a relative frontend URL or send the file to a viewer.
      const blob=await api.get('/resources/'+encodeURIComponent(resource._id)+'/download',{responseType:'blob'});
      const objectUrl=URL.createObjectURL(blob);
      const anchor=document.createElement('a');
      anchor.href=objectUrl;
      anchor.download=(resource.fileName || url.split('/').at(-1) || 'resource').replace(/[\\/]/g,'_');
      document.body.appendChild(anchor);anchor.click();anchor.remove();
      setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
      onOpen?.();
    } catch {
      toast.error('This file could not be downloaded. Sign in or check its review status.');
    } finally {setBusy(false);}
  };
  return <InteractiveHoverButton type="button" size={size} variant={variant} disabled={!available||busy}
    loading={busy} onClick={handle} text={!available?'Unavailable':local?'Download':'Open source'}
    title={resource?.downloadMessage || (!available?'Document unavailable':undefined)}
    icon={!available?<LockKeyhole className="w-3.5 h-3.5"/>:local?<Download className="w-3.5 h-3.5"/>:<ExternalLink className="w-3.5 h-3.5"/>}/>;
}
