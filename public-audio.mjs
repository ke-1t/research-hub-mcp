import { audioAsrConfiguration, MAX_AUDIO_BYTES, transcribeFetchedAudio, validateAsrLanguage } from './local-asr.mjs';
import { getBytes, publicUrl, ReaderError } from './network.mjs';

const forbiddenHosts=[
  'youtube.com','youtu.be','youtube-nocookie.com','googlevideo.com','ytimg.com',
  'bilibili.com','bilibili.tv','b23.tv','bilivideo.com','bilivideo.cn','hdslb.com','biliapi.net',
];
const unsafeAudioUrl=()=>new ReaderError('unsafe_url','Use a direct WAV URL on the operator-configured public HTTPS origin, without query parameters.');

function onForbiddenHost(hostname) {
  return forbiddenHosts.some(host=>hostname===host||hostname.endsWith(`.${host}`));
}

function configuredOrigin(value) {
  if (!value) throw new ReaderError('not_configured','Configure RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN to enable public audio transcription.');
  let raw;
  try { raw=new URL(value); }
  catch { throw new ReaderError('invalid_configuration','The public audio origin must be one exact HTTPS origin.'); }
  let url;
  try { url=publicUrl(value); }
  catch { throw new ReaderError('invalid_configuration','The public audio origin must be one exact public HTTPS origin.'); }
  if ((value!==url.origin&&value!==`${url.origin}/`) || raw.pathname!=='/' || raw.search || raw.hash || onForbiddenHost(url.hostname)) {
    throw new ReaderError('invalid_configuration','The public audio origin must be one exact public HTTPS origin outside video platforms.');
  }
  return url.origin;
}

function authorizedSource(value,origin) {
  let url;
  try { url=publicUrl(value); }
  catch { throw unsafeAudioUrl(); }
  let raw;
  try { raw=new URL(value); }
  catch { throw unsafeAudioUrl(); }
  if (raw.search || raw.hash || raw.href.includes('?') || raw.href.includes('#') || onForbiddenHost(url.hostname)) throw unsafeAudioUrl();
  if (url.origin!==origin) throw new ReaderError('origin_not_allowed','The WAV URL must use the exact origin configured by the operator.');
  return url;
}

async function fetchAudioBytes(source,fetchBytes) {
  const response=await fetchBytes(source,{signal:AbortSignal.timeout(12_000),
    accept:'audio/wav, audio/x-wav, audio/wave, audio/vnd.wave, application/octet-stream',
    maxBytes:MAX_AUDIO_BYTES});
  const status=response?.status;
  if (response?.location || (status>=300&&status<400)) {
    throw new ReaderError('upstream_redirect','The audio source attempted a redirect.');
  }
  if (!Number.isInteger(status) || status<200 || status>=300) {
    throw new ReaderError('upstream_error','The audio source did not return a successful response.');
  }
  if (!Buffer.isBuffer(response?.body) || response.body.length>MAX_AUDIO_BYTES) {
    throw new ReaderError('invalid_audio','The source did not return a WAV sample within the byte limit.');
  }
  return response.body;
}

export async function transcribeAuthorizedPublicAudio({url,rights_holder_authorized,language='auto'}={}, {
  env=process.env,fetchBytes=getBytes,execute,
}={}) {
  if (rights_holder_authorized!==true) {
    throw new ReaderError('authorization_required','Confirm rights-holder authorization for this audio before transcription.');
  }
  validateAsrLanguage(language);
  const origin=configuredOrigin(env.RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN);
  const asr=audioAsrConfiguration({cli:env.RESEARCH_HUB_ASR_CLI||'',model:env.RESEARCH_HUB_ASR_MODEL||''});
  const source=authorizedSource(url,origin);
  const result=await transcribeFetchedAudio(()=>fetchAudioBytes(source,fetchBytes),{...asr,language,execute});
  return {...result,input_source_method:'authorized_public_https',source_url:source.href,
    rights_holder_authorization:'caller_attested'};
}
