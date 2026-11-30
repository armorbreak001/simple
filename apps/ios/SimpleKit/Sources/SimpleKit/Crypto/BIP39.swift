import Foundation
import CommonCrypto

/// BIP-39 seed derivation. Matches `@scure/bip39`'s `mnemonicToSeedSync`:
/// PBKDF2-HMAC-SHA512 with 2048 iterations over the NFKD-normalized mnemonic,
/// salted with "mnemonic" + passphrase.
public enum BIP39 {
    public enum Error: Swift.Error {
        case derivationFailed
    }

    /// Derive the 64-byte seed from a mnemonic phrase and optional passphrase.
    public static func seed(mnemonic: String, passphrase: String = "") throws -> [UInt8] {
        let normalizedMnemonic = mnemonic.decomposedStringWithCompatibilityMapping
        let normalizedSalt = ("mnemonic" + passphrase).decomposedStringWithCompatibilityMapping

        let passwordBytes = [UInt8](normalizedMnemonic.utf8)
        let saltBytes = [UInt8](normalizedSalt.utf8)

        var derived = [UInt8](repeating: 0, count: 64)
        let status = passwordBytes.withUnsafeBufferPointer { pw -> Int32 in
            saltBytes.withUnsafeBufferPointer { salt -> Int32 in
                let pwPtr = pw.baseAddress.map {
                    UnsafeRawPointer($0).bindMemory(to: Int8.self, capacity: pw.count)
                }
                return CCKeyDerivationPBKDF(
                    CCPBKDFAlgorithm(kCCPBKDF2),
                    pwPtr,
                    pw.count,
                    salt.baseAddress,
                    salt.count,
                    CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA512),
                    2048,
                    &derived,
                    derived.count
                )
            }
        }
        guard status == kCCSuccess else { throw Error.derivationFailed }
        return derived
    }
}
