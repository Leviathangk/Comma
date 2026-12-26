/* A saved file handed to an application (open_with.c `comma_open_with_start`; the Electron client's FileApplications
 * addon, native/macos/FileApplications/src/file_applications.mm `OpenFile`, and its `shell.openPath` for the system's
 * default): NSWorkspace's own asynchronous open, answered by its completion handler once the application is up. The file's
 * applications are listed again first, on a queue of the system's, so the thread that draws waits for nothing. */
#import <AppKit/AppKit.h>

void comma_open_with_told(int id, int answer);
int comma_open_with_listed(const char *path, const char *app);

enum { kTaken = 1, kRefused = 2 };

int comma_open_with_start_mac(int id, const char *path, const char *app) {
  @autoreleasepool {
    NSString *file = [NSString stringWithUTF8String:path];
    NSString *with = [NSString stringWithUTF8String:app];
    if (!file || !with) return 0;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
      @autoreleasepool {
        @try {
          NSWorkspace *ws = [NSWorkspace sharedWorkspace];
          NSWorkspaceOpenConfiguration *how = [NSWorkspaceOpenConfiguration configuration];
          NSURL *url = [NSURL fileURLWithPath:file];
          if (with.length == 0) {
            [ws openURL:url configuration:how completionHandler:^(NSRunningApplication *up, NSError *error) {
              (void)up;
              comma_open_with_told(id, error ? kRefused : kTaken);
            }];
          } else if (comma_open_with_listed(file.UTF8String, with.UTF8String)) {
            [ws openURLs:@[ url ] withApplicationAtURL:[NSURL fileURLWithPath:with]
                                          configuration:how
                                      completionHandler:^(NSRunningApplication *up, NSError *error) {
                                        comma_open_with_told(id, up && !error ? kTaken : kRefused);
                                      }];
          } else {
            comma_open_with_told(id, kRefused);
          }
        } @catch (NSException *e) {
          (void)e;
          comma_open_with_told(id, kRefused);
        }
      }
    });
    return 1;
  }
}
