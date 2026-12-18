#import <Foundation/Foundation.h>
#import <IOKit/ps/IOPowerSources.h>
#import <IOKit/ps/IOPSKeys.h>
#import <CoreBluetooth/CoreBluetooth.h>
#import <IOBluetooth/IOBluetooth.h>

// No manager creation, discovery, pairing or permission request.
char *oi_devices(void) {
    @autoreleasepool {
        NSMutableDictionary *result = [NSMutableDictionary dictionary];
        CFTypeRef info = IOPSCopyPowerSourcesInfo();
        if (info) {
            NSArray *sources = CFBridgingRelease(IOPSCopyPowerSourcesList(info));
            for (id source in sources) {
                NSDictionary *d = (__bridge NSDictionary *)IOPSGetPowerSourceDescription(info, (__bridge CFTypeRef)source);
                if (![d[@kIOPSTypeKey] isEqual:@kIOPSInternalBatteryType]) continue;
                NSNumber *capacity = d[@kIOPSCurrentCapacityKey], *max = d[@kIOPSMaxCapacityKey];
                if (capacity && max.doubleValue > 0 && capacity.doubleValue >= 0 && capacity.doubleValue <= max.doubleValue)
                    result[@"percent"] = @(lround(100 * capacity.doubleValue / max.doubleValue));
                if (d[@kIOPSIsChargingKey]) result[@"charging"] = @([d[@kIOPSIsChargingKey] boolValue]);
                break;
            }
            CFRelease(info);
        }
        if (@available(macOS 10.15, *)) {
            if (CBManager.authorization == CBManagerAuthorizationAllowedAlways) {
                NSArray *paired = IOBluetoothDevice.pairedDevices;
                if (paired) {
                    NSMutableArray *connected = [NSMutableArray array];
                    for (IOBluetoothDevice *device in paired) {
                        if (device.isConnected && device.addressString) [connected addObject:device.addressString];
                    }
                    result[@"bluetooth"] = connected;
                }
            }
        }
        NSData *json = [NSJSONSerialization dataWithJSONObject:result options:0 error:nil];
        return json ? strdup([[NSString alloc] initWithData:json encoding:NSUTF8StringEncoding].UTF8String) : NULL;
    }
}
void oi_free_devices(char *ptr) { free(ptr); }

// Background polling must never open an Automation consent dialog.
#import <ApplicationServices/ApplicationServices.h>
bool oi_media_allowed(pid_t pid) {
    AEAddressDesc target = {typeNull, NULL};
    if (AECreateDesc(typeKernelProcessID, &pid, sizeof(pid), &target) != noErr) return false;
    OSStatus result = AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, false);
    AEDisposeDesc(&target);
    return result == noErr;
}
