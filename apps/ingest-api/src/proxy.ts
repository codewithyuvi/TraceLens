// Which proxies in front of the ingest API to believe about a client's address (TRUST_PROXY).
// Behind a proxy, every request seems to come from the proxy, so without this all clients would
// share one IP rate limit. In docker-compose.prod.yml it is 1: the one hop Caddy adds.
export function trustProxy(value: string | undefined): false | number | string {
    const setting = value?.trim();
    if (!setting || setting === 'false') return false;
    if (setting === 'true') {
        throw new Error('TRUST_PROXY=true would let any client fake its address. Use the number of proxies in front, such as 1.');
    }
    if (/^\d+$/.test(setting)) return Number(setting);
    return setting; // Proxy addresses or subnets, such as "10.0.0.0/8"
}
