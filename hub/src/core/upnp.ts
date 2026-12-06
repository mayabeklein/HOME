// The home router's UPnP gateway service (the router's own admin page is locked by the provider).
const ROOT = process.env.UPNP_ROOT ?? 'http://10.0.0.138:5431/rootDesc.xml';

export type Gateway = { service: string; url: string };
export async function gateway(root: string = ROOT): Promise<Gateway> {
  const xml = await (await fetch(root, { signal: AbortSignal.timeout(5000) })).text();
  for (const type of ['WANIPConnection:2', 'WANIPConnection:1', 'WANPPPConnection:1']) {
    const m = new RegExp(`<serviceType>(urn:schemas-upnp-org:service:${type})</serviceType>[^]*?<controlURL>([^<]+)</controlURL>`).exec(xml);
    if (m) return { service: m[1], url: new URL(m[2], root).href };
  }
  throw new Error('router has no UPnP WAN connection service');
}
export async function call(gw: Gateway, action: string, args: Record<string, string | number> = {}): Promise<Record<string, string>> {
  const body = `<?xml version="1.0"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:${action} xmlns:u="${gw.service}">${Object.entries(args).map(([k, v]) => `<${k}>${v}</${k}>`).join('')}</u:${action}></s:Body></s:Envelope>`;
  const r = await fetch(gw.url, { method: 'POST', headers: { 'content-type': 'text/xml; charset="utf-8"', soapaction: `"${gw.service}#${action}"` }, body, signal: AbortSignal.timeout(6000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`${action}: ${/<errorDescription>([^<]*)/.exec(text)?.[1] ?? ''} (${/<errorCode>(\d+)/.exec(text)?.[1] ?? r.status})`);
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/<(New\w+)>([^<]*)<\/\1>/g)) out[m[1]] = m[2];
  return out;
}
export async function mappings(gw: Gateway) {
  const list: Record<string, string>[] = [];
  for (let i = 0; i < 64; i++) {
    try { list.push(await call(gw, 'GetGenericPortMappingEntry', { NewPortMappingIndex: i })); } catch { break; }
  }
  return list;
}
export const add = (gw: Gateway, proto: string, ext: number, ip: string, port: number, desc: string, lease = 0) => call(gw, 'AddPortMapping', {
  NewRemoteHost: '', NewExternalPort: ext, NewProtocol: proto.toUpperCase(), NewInternalPort: port, NewInternalClient: ip,
  NewEnabled: 1, NewPortMappingDescription: desc, NewLeaseDuration: lease });
export const remove = (gw: Gateway, proto: string, ext: number) => call(gw, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: ext, NewProtocol: proto.toUpperCase() });

