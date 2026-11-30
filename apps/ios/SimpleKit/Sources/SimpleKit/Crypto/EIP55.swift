import Foundation

/// EIP-55 mixed-case checksum encoding for 20-byte Ethereum addresses.
public enum EIP55 {
    /// Produce a `0x`-prefixed, EIP-55 checksummed address from 20 raw bytes.
    public static func checksum(_ address: [UInt8]) -> String {
        precondition(address.count == 20, "Address must be 20 bytes")
        let lower = address.map { String(format: "%02x", $0) }.joined()
        let hash = Keccak256.hash([UInt8](lower.utf8))

        var result = "0x"
        for (i, char) in lower.enumerated() {
            if char >= "a" && char <= "f" {
                // Nibble i of the hash: high nibble for even i, low nibble for odd i.
                let nibble = (hash[i / 2] >> (i % 2 == 0 ? 4 : 0)) & 0x0f
                result.append(nibble >= 8 ? Character(char.uppercased()) : char)
            } else {
                result.append(char)
            }
        }
        return result
    }
}
