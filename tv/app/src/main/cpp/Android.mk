LOCAL_PATH := $(call my-dir)

include $(CLEAR_VARS)
LOCAL_MODULE := veraffmpeg
LOCAL_SRC_FILES := veraffmpeg.c
LOCAL_C_INCLUDES := $(LOCAL_PATH)/ffmpeg
LOCAL_CFLAGS := -O2 -Wall -Wextra -Werror -Wno-unused-parameter -Wno-deprecated-declarations -fvisibility=hidden
LOCAL_LDLIBS := -llog -ldl
# (Android 15 has phones with pages of 16 KB)
LOCAL_LDFLAGS := -Wl,-z,max-page-size=16384
include $(BUILD_SHARED_LIBRARY)
