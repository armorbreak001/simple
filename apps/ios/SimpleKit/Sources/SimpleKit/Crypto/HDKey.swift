import Foundation
import Crypto
import P256K
import libsecp256k1

/// BIP-32 hierarchical deterministic key derivation over secp256k1.
/// Mirrors `@scure/bip32`'s `HDKey` for the derivation paths Simple uses
/// (e.g. `m/44'/60'/0'/0/0`).
public struct HDKey {
    public let privateKey: [UInt8] // 32 bytes
    public let chainCode: [UInt8] // 32 bytes

    private static let hardenedOffset: UInt32 = 0x8000_0000

    public enum Error: Swift.Error {
        case invalidPath(String)
        case derivationFailed
    }

    /// Build the master key from a BIP-32 seed (HMAC-SHA512 with key "Bitcoin seed").
    public static func master(seed: [UInt8]) -> HDKey {
        let i = hmacSHA512(key: [UInt8]("Bitcoin seed".utf8), data: seed)
        return HDKey(privateKey: Array(i[0..<32]), chainCode: Array(i[32..<64]))
    }

    /// Derive a child key along a path string like `m/44'/60'/0'/0/0`.
    public func derive(path: String) throws -> HDKey {
        let components = path.split(separator: "/").map(String.init)
        guard let first = components.first, first == "m" || first == "M" else {
            throw Error.invalidPath(path)
        }
        var key = self
        for component in components.dropFirst() {
            var raw = component
            var hardened = false
            if raw.hasSuffix("'") || raw.hasSuffix("h") || raw.hasSuffix("H") {
                hardened = true
                raw = String(raw.dropLast())
            }
            guard let index = UInt32(raw) else { throw Error.invalidPath(path) }
            key = try key.child(index: hardened ? index + HDKey.hardenedOffset : index)
        }
        return key
    }

    private func child(index: UInt32) throws -> HDKey {
        var data = [UInt8]()
        if index >= HDKey.hardenedOffset {
            data.append(0x00)
            data.append(contentsOf: privateKey)
        } else {
            data.append(contentsOf: try HDKey.compressedPublicKey(privateKey))
        }
        data.append(contentsOf: HDKey.ser32(index))

        let i = HDKey.hmacSHA512(key: chainCode, data: data)
        let il = Array(i[0..<32])
        let childChainCode = Array(i[32..<64])

        var childPrivate = privateKey
        let ok = il.withUnsafeBufferPointer { ilPtr -> Bool in
            childPrivate.withUnsafeMutableBufferPointer { cpPtr -> Bool in
                secp256k1_ec_seckey_tweak_add(
                    secp256k1_context_static,
                    cpPtr.baseAddress,
                    ilPtr.baseAddress
                ) == 1
            }
        }
        guard ok else { throw Error.derivationFailed }
        return HDKey(privateKey: childPrivate, chainCode: childChainCode)
    }

    // MARK: - Helpers

    static func hmacSHA512(key: [UInt8], data: [UInt8]) -> [UInt8] {
        let symmetricKey = SymmetricKey(data: key)
        var hmac = Crypto.HMAC<SHA512>(key: symmetricKey)
        hmac.update(data: data)
        return Array(hmac.finalize())
    }

    static func ser32(_ value: UInt32) -> [UInt8] {
        [
            UInt8((value >> 24) & 0xff),
            UInt8((value >> 16) & 0xff),
            UInt8((value >> 8) & 0xff),
            UInt8(value & 0xff),
        ]
    }

    static func compressedPublicKey(_ privateKey: [UInt8]) throws -> [UInt8] {
        let key = try P256K.Signing.PrivateKey(dataRepresentation: privateKey, format: .compressed)
        return [UInt8](key.publicKey.dataRepresentation)
    }
}
