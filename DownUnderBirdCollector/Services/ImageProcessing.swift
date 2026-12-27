import UIKit
import ImageIO
import CoreLocation

/// The two JPEGs stored for every sighting.
struct ProcessedPhoto {
    let full: Data
    let thumbnail: Data
}

enum ImageProcessing {
    static let fullMaxDimension: CGFloat = 2048
    static let thumbnailMaxDimension: CGFloat = 400
    /// The copy kept in the account: about 200 KB.
    static let copyMaxDimension: CGFloat = 1280

    enum ProcessingError: LocalizedError {
        case encodingFailed

        var errorDescription: String? { "Couldn't prepare the photo for saving." }
    }

    /// The smaller copy of a saved photo that is kept in the account.
    static func reducedCopy(of photo: Data) -> Data? {
        UIImage(data: photo).flatMap { resized($0, maxDimension: copyMaxDimension).jpegData(compressionQuality: 0.7) }
    }

    /// A photo that came back from the account, with the small picture for lists.
    static func restored(from copy: Data) -> ProcessedPhoto? {
        guard let image = UIImage(data: copy),
              let thumbnail = resized(image, maxDimension: thumbnailMaxDimension).jpegData(compressionQuality: 0.8) else { return nil }
        return ProcessedPhoto(full: copy, thumbnail: thumbnail)
    }

    /// Scales `image` so its longest side is at most `maxDimension` pixels.
    /// Always redraws, which also bakes in the EXIF orientation.
    static func resized(_ image: UIImage, maxDimension: CGFloat) -> UIImage {
        let pixelWidth = image.size.width * image.scale
        let pixelHeight = image.size.height * image.scale
        let longest = max(pixelWidth, pixelHeight)
        let factor = longest > maxDimension ? maxDimension / longest : 1
        let target = CGSize(width: (pixelWidth * factor).rounded(), height: (pixelHeight * factor).rounded())

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: target, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }

    /// Downscales and encodes a photo plus thumbnail. Re-encoding also strips
    /// the original EXIF (including GPS) from the stored files.
    static func process(_ image: UIImage) throws -> ProcessedPhoto {
        guard
            let full = resized(image, maxDimension: fullMaxDimension).jpegData(compressionQuality: 0.85),
            let thumbnail = resized(image, maxDimension: thumbnailMaxDimension).jpegData(compressionQuality: 0.8)
        else {
            throw ProcessingError.encodingFailed
        }
        return ProcessedPhoto(full: full, thumbnail: thumbnail)
    }

    /// The square of `image` centred at (`x`, `y`), as shares of its width and
    /// height, whose side is `size` of the shorter side.
    static func crop(_ image: UIImage, x: Double, y: Double, size: Double) -> UIImage {
        let side = min(image.size.width, image.size.height) * size
        let origin = CGPoint(x: min(max(image.size.width * x - side / 2, 0), image.size.width - side),
                             y: min(max(image.size.height * y - side / 2, 0), image.size.height - side))
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        format.opaque = true
        return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { _ in
            image.draw(at: CGPoint(x: -origin.x, y: -origin.y))
        }
    }

    /// Reads the capture date and GPS position embedded in image data.
    static func metadata(from data: Data) -> (takenAt: Date?, coordinate: CLLocationCoordinate2D?) {
        guard
            let source = CGImageSourceCreateWithData(data as CFData, nil),
            let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        else {
            return (nil, nil)
        }
        return (takenAt(from: properties), coordinate(from: properties))
    }

    private static func coordinate(from properties: [CFString: Any]) -> CLLocationCoordinate2D? {
        guard
            let gps = properties[kCGImagePropertyGPSDictionary] as? [CFString: Any],
            var latitude = gps[kCGImagePropertyGPSLatitude] as? Double,
            var longitude = gps[kCGImagePropertyGPSLongitude] as? Double
        else {
            return nil
        }
        if (gps[kCGImagePropertyGPSLatitudeRef] as? String)?.uppercased() == "S" { latitude = -latitude }
        if (gps[kCGImagePropertyGPSLongitudeRef] as? String)?.uppercased() == "W" { longitude = -longitude }
        let coordinate = CLLocationCoordinate2D(latitude: latitude, longitude: longitude)
        return CLLocationCoordinate2DIsValid(coordinate) ? coordinate : nil
    }

    private static func takenAt(from properties: [CFString: Any]) -> Date? {
        guard
            let exif = properties[kCGImagePropertyExifDictionary] as? [CFString: Any],
            let stamp = exif[kCGImagePropertyExifDateTimeOriginal] as? String
        else {
            return nil
        }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        if let offset = exif[kCGImagePropertyExifOffsetTimeOriginal] as? String {
            formatter.dateFormat = "yyyy:MM:dd HH:mm:ssxxx"
            if let date = formatter.date(from: stamp + offset) { return date }
        }
        formatter.dateFormat = "yyyy:MM:dd HH:mm:ss"
        formatter.timeZone = .current
        return formatter.date(from: stamp)
    }
}
