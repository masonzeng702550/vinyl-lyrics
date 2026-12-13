import Foundation

public enum RoomSize: String, Codable, CaseIterable, Sendable {
    case small, medium, large
}

public enum SurroundMode: String, Codable, CaseIterable, Sendable {
    case stereoPlus, hall, club
    public var displayName: String {
        switch self {
        case .stereoPlus: return "Stereo+"
        case .hall: return "Hall"
        case .club: return "Club"
        }
    }
}

/// The full state of the three effect modules plus output trim. Persisted as
/// part of a ``Preset`` and applied to the ``AudioEngine`` as a unit.
public struct EffectParams: Codable, Equatable, Sendable {
    public var bassGainDB: Double      // 0...12
    public var bassFreqHz: Double      // 60...150
    public var spaceMix: Double        // 0...1
    public var spaceRoom: RoomSize
    public var headTracking: Bool
    public var surroundWidth: Double   // 0...1
    public var surroundMode: SurroundMode
    public var outputTrimDB: Double    // -6...6

    public init(bassGainDB: Double = 6,
                bassFreqHz: Double = 90,
                spaceMix: Double = 0.3,
                spaceRoom: RoomSize = .medium,
                headTracking: Bool = true,
                surroundWidth: Double = 0.4,
                surroundMode: SurroundMode = .stereoPlus,
                outputTrimDB: Double = 0) {
        self.bassGainDB = bassGainDB
        self.bassFreqHz = bassFreqHz
        self.spaceMix = spaceMix
        self.spaceRoom = spaceRoom
        self.headTracking = headTracking
        self.surroundWidth = surroundWidth
        self.surroundMode = surroundMode
        self.outputTrimDB = outputTrimDB
    }

    public static let flat = EffectParams(bassGainDB: 0, spaceMix: 0,
                                          surroundWidth: 0, surroundMode: .stereoPlus)
}
