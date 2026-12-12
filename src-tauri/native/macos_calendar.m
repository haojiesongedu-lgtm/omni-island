#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

#if __MAC_OS_X_VERSION_MAX_ALLOWED < 140000
#error "The Calendar bridge requires the macOS 14 SDK or later to distinguish full and write-only access."
#endif

static char *dup_nsstring(NSString *str) {
    if (!str) return NULL;
    const char *utf8 = [str UTF8String];
    if (!utf8) return NULL;
    return strdup(utf8);
}

static char *json_to_cstr(id obj) {
    NSError *err = nil;
    NSData *data = [NSJSONSerialization dataWithJSONObject:obj options:0 error:&err];
    if (!data) {
        return strdup("{\"ok\":false,\"error\":\"JSON serialization failed\"}");
    }
    NSString *str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return dup_nsstring(str);
}

// All store access and request bookkeeping run on this queue. The callback
// returns to the queue before releasing any waiting Webview commands.
static dispatch_queue_t calendar_queue(void) {
    static dispatch_queue_t queue;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        queue = dispatch_queue_create("com.omniisland.desktop.calendar", DISPATCH_QUEUE_SERIAL);
    });
    return queue;
}

static EKEventStore *store;
static NSInteger last_auth = -1;
static dispatch_group_t pending_request;
static NSMutableDictionary *request_result;

static EKAuthorizationStatus authorization(void) {
    EKAuthorizationStatus auth = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
    if (!pending_request && last_auth != auth) {
        store = nil;
        last_auth = auth;
    }
    return auth;
}

static EKEventStore *shared_store(void) {
    if (!store) store = [[EKEventStore alloc] init];
    return store;
}

static const char *auth_status_str(EKAuthorizationStatus status) {
    switch (status) {
        case EKAuthorizationStatusNotDetermined:
            return "not_determined";
        case EKAuthorizationStatusRestricted:
            return "restricted";
        case EKAuthorizationStatusDenied:
            return "denied";
        // The SDK aliases the legacy Authorized value to FullAccess.
        case EKAuthorizationStatusFullAccess:
            return "authorized";
        case EKAuthorizationStatusWriteOnly:
            return "write_only";
        default:
            return "unsupported";
    }
}

static NSString *hex_from_cgcolor(CGColorRef cg) {
    if (!cg) return @"#38bdf8";
    CGColorSpaceRef rgbSpace = CGColorSpaceCreateDeviceRGB();
    CGColorRef converted = CGColorCreateCopyByMatchingToColorSpace(rgbSpace, kCGRenderingIntentDefault, cg, NULL);
    CGColorSpaceRelease(rgbSpace);
    const CGFloat *comps = converted ? CGColorGetComponents(converted) : CGColorGetComponents(cg);
    size_t count = converted ? CGColorGetNumberOfComponents(converted) : CGColorGetNumberOfComponents(cg);
    int r = 56, g = 189, b = 248;
    if (count >= 3 && comps) {
        r = (int)(comps[0] * 255.0 + 0.5);
        g = (int)(comps[1] * 255.0 + 0.5);
        b = (int)(comps[2] * 255.0 + 0.5);
    }
    if (converted) CGColorRelease(converted);
    return [NSString stringWithFormat:@"#%02x%02x%02x", r, g, b];
}

void omni_cal_free_str(char *ptr) {
    if (ptr) free(ptr);
}

static BOOL can_read(EKAuthorizationStatus auth) {
    return strcmp(auth_status_str(auth), "authorized") == 0;
}

static char *status_json(double start_ms, double end_ms) {
    @autoreleasepool {
        EKAuthorizationStatus auth = authorization();
        NSMutableArray *calList = [NSMutableArray array];
        NSMutableArray *eventList = [NSMutableArray array];
        NSUInteger count = 0;
        BOOL hasRange = isfinite(start_ms) && isfinite(end_ms) && end_ms > start_ms;
        if (!pending_request && can_read(auth)) {
            EKEventStore *eventStore = shared_store();
            [eventStore refreshSourcesIfNecessary];
            NSArray<EKCalendar *> *cals = [eventStore calendarsForEntityType:EKEntityTypeEvent];
            count = cals.count;
            if (hasRange) {
                EKCalendar *defaultCal = [eventStore defaultCalendarForNewEvents];
                for (EKCalendar *cal in cals) {
                    [calList addObject:@{
                        @"id": cal.calendarIdentifier ?: @"",
                        @"title": cal.title ?: @"",
                        @"writable": @(cal.allowsContentModifications),
                        @"isDefault": @(defaultCal && [cal.calendarIdentifier isEqualToString:defaultCal.calendarIdentifier]),
                        @"color": hex_from_cgcolor(cal.CGColor)
                    }];
                }
                NSDate *start = [NSDate dateWithTimeIntervalSince1970:start_ms / 1000.0];
                NSDate *end = [NSDate dateWithTimeIntervalSince1970:end_ms / 1000.0];
                NSPredicate *pred = [eventStore predicateForEventsWithStartDate:start endDate:end calendars:nil];
                NSArray<EKEvent *> *events = [[eventStore eventsMatchingPredicate:pred] sortedArrayUsingSelector:@selector(compareStartDateWithEvent:)];
                for (EKEvent *ev in events) {
                    if ([ev.startDate compare:end] != NSOrderedAscending ||
                        ([ev.startDate compare:start] == NSOrderedAscending &&
                         [ev.endDate compare:start] != NSOrderedDescending)) continue;
                    [eventList addObject:@{
                        @"id": ev.eventIdentifier ?: @"",
                        @"title": ev.title ?: @"(无标题)",
                        @"notes": ev.notes ?: @"",
                        @"location": ev.location ?: @"",
                        @"calendarId": ev.calendar.calendarIdentifier ?: @"",
                        @"calendarTitle": ev.calendar.title ?: @"",
                        @"calendarColor": hex_from_cgcolor(ev.calendar.CGColor),
                        @"writable": @(ev.calendar.allowsContentModifications),
                        @"allDay": @(ev.allDay),
                        @"startMs": @((long long)([ev.startDate timeIntervalSince1970] * 1000.0)),
                        @"endMs": @((long long)([ev.endDate timeIntervalSince1970] * 1000.0)),
                    }];
                }
            }
        }
        EKAuthorizationStatus latest = authorization();
        if (latest != auth) {
            [calList removeAllObjects];
            [eventList removeAllObjects];
            count = 0;
        }

        return json_to_cstr(@{
            @"available": @YES,
            @"permission": [NSString stringWithUTF8String:auth_status_str(latest)],
            @"calendarCount": @(count),
            @"calendars": calList,
            @"events": eventList
        });
    }
}

char *omni_cal_status_json(double start_ms, double end_ms) {
    __block char *json;
    dispatch_sync(calendar_queue(), ^{ json = status_json(start_ms, end_ms); });
    return json;
}

char *omni_cal_request_access_json(void) {
    @autoreleasepool {
        __block dispatch_group_t group;
        __block NSDictionary *result;
        dispatch_sync(calendar_queue(), ^{
            if (pending_request) {
                group = pending_request;
                result = request_result;
                return;
            }
            EKAuthorizationStatus auth = authorization();
            if (auth != EKAuthorizationStatusNotDetermined &&
                strcmp(auth_status_str(auth), "write_only") != 0) {
                result = @{@"granted": @(can_read(auth)), @"error": [NSNull null]};
                return;
            }

            pending_request = dispatch_group_create();
            dispatch_group_enter(pending_request);
            request_result = [NSMutableDictionary dictionary];
            group = pending_request;
            result = request_result;
            EKEventStore *eventStore = shared_store();
            void (^completion)(BOOL, NSError *) = ^(BOOL granted, NSError *error) {
                dispatch_async(calendar_queue(), ^{
                    dispatch_group_t finished = pending_request;
                    pending_request = nil;
                    // Discard the store used before the consent decision.
                    [store reset];
                    store = nil;
                    EKAuthorizationStatus updated = authorization();
                    if (can_read(updated)) [shared_store() refreshSourcesIfNecessary];
                    request_result[@"granted"] = @(granted || can_read(updated));
                    request_result[@"error"] = granted || can_read(updated) || !error
                        ? [NSNull null] : error.localizedDescription;
                    request_result = nil;
                    dispatch_group_leave(finished);
                });
            };
            if (@available(macOS 14.0, *)) {
                [eventStore requestFullAccessToEventsWithCompletion:completion];
            } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
                [eventStore requestAccessToEntityType:EKEntityTypeEvent completion:completion];
#pragma clang diagnostic pop
            }
        });

        // Never wait on the store queue or AppKit's main thread.
        if (group) dispatch_group_wait(group, DISPATCH_TIME_FOREVER);
        return json_to_cstr(result);
    }
}

static char *upsert_event_json(const char *payload_json) {
    @autoreleasepool {
        if (!payload_json) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"Empty payload"});
        }
        NSData *data = [NSData dataWithBytes:payload_json length:strlen(payload_json)];
        NSError *parseErr = nil;
        NSDictionary *dict = [NSJSONSerialization JSONObjectWithData:data options:0 error:&parseErr];
        if (![dict isKindOfClass:[NSDictionary class]]) {
            return json_to_cstr(@{@"ok": @NO, @"error": parseErr.localizedDescription ?: @"Invalid JSON"});
        }

        if (!can_read(authorization()) || pending_request) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"需要 macOS 日历完整访问权限"});
        }
        EKEventStore *store = shared_store();
        NSString *evId = [dict[@"id"] isKindOfClass:[NSString class]] ? dict[@"id"] : nil;
        EKEvent *ev = nil;
        if (evId.length > 0) {
            ev = [store eventWithIdentifier:evId];
            if (!ev) {
                return json_to_cstr(@{@"ok": @NO, @"error": @"未找到要编辑的日程"});
            }
        } else {
            ev = [EKEvent eventWithEventStore:store];
        }

        NSString *title = [dict[@"title"] isKindOfClass:[NSString class]] ? dict[@"title"] : @"";
        NSString *trimmed = [title stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (trimmed.length == 0) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"日程标题不能为空"});
        }
        ev.title = trimmed;
        if ([dict[@"notes"] isKindOfClass:[NSString class]]) {
            ev.notes = dict[@"notes"];
        }
        if ([dict[@"location"] isKindOfClass:[NSString class]]) {
            ev.location = dict[@"location"];
        }
        BOOL allDay = [dict[@"allDay"] boolValue];
        ev.allDay = allDay;

        double startMs = [dict[@"startMs"] doubleValue];
        double endMs = [dict[@"endMs"] doubleValue];
        if (endMs <= startMs) {
            endMs = startMs + 3600.0 * 1000.0;
        }
        ev.startDate = [NSDate dateWithTimeIntervalSince1970:startMs / 1000.0];
        ev.endDate = [NSDate dateWithTimeIntervalSince1970:endMs / 1000.0];

        NSString *calId = [dict[@"calendarId"] isKindOfClass:[NSString class]] ? dict[@"calendarId"] : nil;
        EKCalendar *targetCal = nil;
        if (calId.length > 0) {
            targetCal = [store calendarWithIdentifier:calId];
        }
        if (!targetCal || !targetCal.allowsContentModifications) {
            targetCal = ev.calendar && ev.calendar.allowsContentModifications ? ev.calendar : [store defaultCalendarForNewEvents];
        }
        if (!targetCal || !targetCal.allowsContentModifications) {
            for (EKCalendar *c in [store calendarsForEntityType:EKEntityTypeEvent]) {
                if (c.allowsContentModifications) { targetCal = c; break; }
            }
        }
        if (!targetCal) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"未找到可写入的 macOS 日历账户"});
        }
        ev.calendar = targetCal;

        NSError *saveErr = nil;
        BOOL saved = [store saveEvent:ev span:EKSpanThisEvent commit:YES error:&saveErr];
        if (!saved) {
            return json_to_cstr(@{@"ok": @NO, @"error": saveErr.localizedDescription ?: @"保存日程失败"});
        }
        return json_to_cstr(@{@"ok": @YES, @"id": ev.eventIdentifier ?: @""});
    }
}

static char *delete_event_json(const char *event_id) {
    @autoreleasepool {
        if (!event_id || strlen(event_id) == 0) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"缺少日程 ID"});
        }
        if (!can_read(authorization()) || pending_request) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"需要 macOS 日历完整访问权限"});
        }
        EKEventStore *store = shared_store();
        NSString *nsId = [NSString stringWithUTF8String:event_id];
        EKEvent *ev = [store eventWithIdentifier:nsId];
        if (!ev) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"日程不存在或已被删除"});
        }
        NSError *rmErr = nil;
        BOOL ok = [store removeEvent:ev span:EKSpanThisEvent commit:YES error:&rmErr];
        if (!ok) {
            return json_to_cstr(@{@"ok": @NO, @"error": rmErr.localizedDescription ?: @"删除日程失败"});
        }
        return json_to_cstr(@{@"ok": @YES});
    }
}

char *omni_cal_upsert_event_json(const char *payload_json) {
    __block char *json;
    dispatch_sync(calendar_queue(), ^{ json = upsert_event_json(payload_json); });
    return json;
}

char *omni_cal_delete_event_json(const char *event_id) {
    __block char *json;
    dispatch_sync(calendar_queue(), ^{ json = delete_event_json(event_id); });
    return json;
}
