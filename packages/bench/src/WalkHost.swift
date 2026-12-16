// Read-only proof for a LaunchServices-launched XCTest target (not generally a child of xcodebuild).
import AppKit
import Darwin
import Security

func refuse(_ reason: String) -> Never { FileHandle.standardError.write(Data((reason + "\n").utf8)); exit(1) }
let args = CommandLine.arguments
let identifier = "com.darkgrade.studio.native"
guard args.count == 3, let pid = Int32(args[1]), pid > 1 else { refuse("Expected PID and bundle path") }
let bundle = URL(fileURLWithPath: args[2]).resolvingSymlinksInPath().standardizedFileURL
let apps = NSRunningApplication.runningApplications(withBundleIdentifier: identifier)
guard apps.count == 1, apps[0].processIdentifier == pid,
      apps[0].bundleURL?.resolvingSymlinksInPath().path == bundle.path,
      apps[0].executableURL?.resolvingSymlinksInPath().path == bundle.appendingPathComponent("Contents/MacOS/Darkgrade Studio").path
else { refuse("Not the unique native walk application") }

// Pin the running code to the actual signed build product (including ad-hoc Debug builds).
let flags = SecCSFlags(rawValue: 0)
var guest: SecCode?, disk: SecStaticCode?, diskInfo: CFDictionary?, req: SecRequirement?
guard SecStaticCodeCreateWithPath(bundle as CFURL, flags, &disk) == errSecSuccess, let disk,
      SecStaticCodeCheckValidity(disk, flags, nil) == errSecSuccess,
      SecCodeCopySigningInformation(disk, SecCSFlags(rawValue: kSecCSSigningInformation), &diskInfo) == errSecSuccess,
      let hash = (diskInfo as? [String:Any])?[kSecCodeInfoUnique as String] as? Data, hash.count == 20,
      SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributePid: NSNumber(value:pid)] as CFDictionary, flags, &guest) == errSecSuccess, let guest
else { refuse("Cannot verify signed build product or running code") }
let cdhash = hash.map { String(format:"%02x", $0) }.joined()
guard SecRequirementCreateWithString("identifier \"\(identifier)\" and cdhash H\"\(cdhash)\"" as CFString, flags, &req) == errSecSuccess,
      SecCodeCheckValidity(guest, flags, req) == errSecSuccess else { refuse("Running code signature differs from walk product") }

// KERN_PROCARGS2 is NUL-delimited; never match argv text or print the lease owner.
var mib = [CTL_KERN, KERN_PROCARGS2, pid], size = 0
guard sysctl(&mib,3,nil,&size,nil,0)==0, size>4 else {refuse("No process environment proof")}
var bytes=[UInt8](repeating:0,count:size)
guard sysctl(&mib,3,&bytes,&size,nil,0)==0, size>4 else {refuse("Cannot read target environment")}
let argc = bytes.withUnsafeBytes { Int($0.loadUnaligned(as:Int32.self)) }
var pos=4
func field() -> ArraySlice<UInt8> {
    let start=pos
    while pos<size && bytes[pos] != 0 { pos+=1 }
    guard pos<size else { refuse("Incomplete process data") }; pos+=1; return bytes[start..<pos-1]
}
_ = field(); while pos<size && bytes[pos]==0 {pos+=1}
guard argc>0 && argc<65536 else {refuse("Invalid argc")}; for _ in 0..<argc {_ = field()}
var fields=[String](); while pos<size && bytes[pos] != 0 { fields.append(String(decoding:field(),as:UTF8.self)) }
for key in ["DARKGRADE_CAMERA","DARKGRADE_LEASED_CAMERAS","DARKGRADE_CAMERA_LEASE","SLATE_HARDWARE_TESTS","STUDIO_MCP_PORT","STUDIO_REPLUG_NONCE"] {
    guard let wanted=ProcessInfo.processInfo.environment[key], !wanted.isEmpty,
          fields.filter({$0.hasPrefix(key+"=")}) == [key+"="+wanted] else {refuse("Target environment differs: \(key)")}
}
print(cdhash)
