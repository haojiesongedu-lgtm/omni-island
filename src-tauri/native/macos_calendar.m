#import <EventKit/EventKit.h>
#import <Foundation/Foundation.h>
#include <stdlib.h>
#include <string.h>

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

static EKEventStore *shared_store(void) {
    static EKEventStore *store = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        store = [[EKEventStore alloc] init];
    });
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
#if defined(__MAC_14_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= 140000
        case EKAuthorizationStatusFullAccess:
            return "authorized";
        case EKAuthorizationStatusWriteOnly:
            return "write_only";
#else
        case EKAuthorizationStatusAuthorized:
            return "authorized";
#endif
        default:
            return "denied";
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

char *omni_cal_status_json(int days) {
    @autoreleasepool {
        EKAuthorizationStatus auth = [EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
        const char *authStr = auth_status_str(auth);
        BOOL authorized = (strcmp(authStr, "authorized") == 0);
        NSMutableArray *calList = [NSMutableArray array];
        NSMutableArray *eventList = [NSMutableArray array];

        if (authorized) {
            EKEventStore *store = shared_store();
            [store refreshSourcesIfNecessary];
            NSArray<EKCalendar *> *cals = [store calendarsForEntityType:EKEntityTypeEvent];
            EKCalendar *defaultCal = [store defaultCalendarForNewEvents];
            for (EKCalendar *cal in cals) {
                [calList addObject:@{
                    @"id": cal.calendarIdentifier ?: @"",
                    @"title": cal.title ?: @"",
                    @"writable": @(cal.allowsContentModifications),
                    @"isDefault": @(defaultCal && [cal.calendarIdentifier isEqualToString:defaultCal.calendarIdentifier]),
                    @"color": hex_from_cgcolor(cal.CGColor)
                }];
            }

            int clampedDays = days < 1 ? 1 : (days > 90 ? 90 : days);
            NSCalendar *gregorian = [NSCalendar currentCalendar];
            NSDate *todayStart = [gregorian startOfDayForDate:[NSDate date]];
            NSDate *start = [gregorian dateByAddingUnit:NSCalendarUnitDay value:-14 toDate:todayStart options:0];
            NSDate *end = [gregorian dateByAddingUnit:NSCalendarUnitDay value:clampedDays toDate:todayStart options:0];
            NSPredicate *pred = [store predicateForEventsWithStartDate:start endDate:end calendars:nil];
            NSArray<EKEvent *> *events = [[store eventsMatchingPredicate:pred] sortedArrayUsingSelector:@selector(compareStartDateWithEvent:)];
            for (EKEvent *ev in events) {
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

        return json_to_cstr(@{
            @"available": @YES,
            @"permission": [NSString stringWithUTF8String:authStr],
            @"calendars": calList,
            @"events": eventList
        });
    }
}

char *omni_cal_request_access_json(void) {
    @autoreleasepool {
        EKEventStore *store = shared_store();
        dispatch_semaphore_t sem = dispatch_semaphore_create(0);
        __block BOOL ok = NO;
        __block NSString *errMsg = nil;

#if defined(__MAC_14_0) && __MAC_OS_X_VERSION_MAX_ALLOWED >= 140000
        if (@available(macOS 14.0, *)) {
            [store requestFullAccessToEventsWithCompletion:^(BOOL granted, NSError * _Nullable error) {
                ok = granted;
                if (error) errMsg = [error localizedDescription];
                dispatch_semaphore_signal(sem);
            }];
        } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
            [store requestAccessToEntityType:EKEntityTypeEvent completion:^(BOOL granted, NSError * _Nullable error) {
                ok = granted;
                if (error) errMsg = [error localizedDescription];
                dispatch_semaphore_signal(sem);
            }];
#pragma clang diagnostic pop
        }
#else
        [store requestAccessToEntityType:EKEntityTypeEvent completion:^(BOOL granted, NSError * _Nullable error) {
            ok = granted;
            if (error) errMsg = [error localizedDescription];
            dispatch_semaphore_signal(sem);
        }];
#endif

        dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 60LL * NSEC_PER_SEC));
        return json_to_cstr(@{
            @"granted": @(ok),
            @"error": errMsg ?: [NSNull null]
        });
    }
}

char *omni_cal_upsert_event_json(const char *payload_json) {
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

char *omni_cal_delete_event_json(const char *event_id) {
    @autoreleasepool {
        if (!event_id || strlen(event_id) == 0) {
            return json_to_cstr(@{@"ok": @NO, @"error": @"缺少日程 ID"});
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
