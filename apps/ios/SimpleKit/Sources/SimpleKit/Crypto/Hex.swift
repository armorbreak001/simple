import Foundation

/// Hex encoding/decoding helpers, matching viem's `0x`-prefixed lowercase output.
public enum Hex {
    /// Encode bytes as a `0x`-prefixed lowercase hex string.
    public static func encode(_ bytes: [UInt8], prefix: Bool = true) -> String {
        let body = bytes.map { String(format: "%02x", $0) }.joined()
        return prefix ? "0x" + body : body
    }

    /// Decode a hex string (with or without `0x` prefix) into bytes.
    /// Returns nil if the string has odd length or contains non-hex characters.
    public static func decode(_ string: String) -> [UInt8]? {
        var s = Substring(string)
        if s.hasPrefix("0x") || s.hasPrefix("0X") {
            s = s.dropFirst(2)
        }
        guard s.count % 2 == 0 else { return nil }
        var out = [UInt8]()
        out.reserveCapacity(s.count / 2)
        var index = s.startIndex
        while index < s.endIndex {
            let next = s.index(index, offsetBy: 2)
            guard let byte = UInt8(s[index..<next], radix: 16) else { return nil }
            out.append(byte)
            index = next
        }
        return out
    }
}
