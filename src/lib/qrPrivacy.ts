/** Wi-Fi 二维码可能包含网络凭据，生成、扫码和旧备份共用这一规则。 */
export function canStoreQrHistory(row: { content: string; kind?: string }): boolean {
  return row.kind !== 'wifi' && !/^\s*wifi\s*:/i.test(row.content)
}
