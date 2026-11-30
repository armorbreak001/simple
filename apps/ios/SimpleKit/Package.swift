// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "SimpleKit",
    platforms: [
        .iOS(.v17),
        .macOS(.v14),
    ],
    products: [
        .library(name: "SimpleKit", targets: ["SimpleKit"]),
    ],
    dependencies: [
        .package(url: "https://github.com/21-DOT-DEV/swift-secp256k1", exact: "0.25.1"),
    ],
    targets: [
        .target(
            name: "SimpleKit",
            dependencies: [
                .product(name: "P256K", package: "swift-secp256k1"),
                .product(name: "libsecp256k1", package: "swift-secp256k1"),
            ]
        ),
        .testTarget(
            name: "SimpleKitTests",
            dependencies: ["SimpleKit"]
        ),
    ]
)
