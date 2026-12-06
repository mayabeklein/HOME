// Talks to the home router's UPnP gateway service: show the public address, list port mappings,
// add or remove one. Used to keep the KLEIN tunnel port open without the router's (locked) admin page.
//   node ops/upnp.mjs status
//   node ops/upnp.mjs add <udp|tcp> <externalPort> <internalIp> <internalPort> <description>
//   node ops/upnp.mjs remove <udp|tcp> <externalPort>
import { gateway, call, mappings, add, remove } from '../hub/src/core/upnp.ts';

if (process.argv[1]?.endsWith('upnp.mjs')) {
  const [cmd, ...a] = process.argv.slice(2);
  const gw = await gateway();
  if (cmd === 'add') console.log('added', await add(gw, a[0], a[1], a[2], a[3], a[4] ?? 'KLEIN'));
  else if (cmd === 'remove') console.log('removed', await remove(gw, a[0], a[1]));
  console.log('public address:', (await call(gw, 'GetExternalIPAddress')).NewExternalIPAddress);
  for (const m of await mappings(gw)) console.log(`  ${m.NewProtocol} ${m.NewExternalPort} -> ${m.NewInternalClient}:${m.NewInternalPort}  "${m.NewPortMappingDescription}"  enabled=${m.NewEnabled} lease=${m.NewLeaseDuration}`);
}
