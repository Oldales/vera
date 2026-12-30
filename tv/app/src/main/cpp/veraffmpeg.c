/*
 * Vera: the one step of Media3's FFmpeg sound decoder that closed the app (vera/proofs/SoundConvertSpec.lean).
 *
 * Media3's ffmpeg_jni.cc (Apache 2.0) sets up a converter for the first piece of sound and uses it for all that follow. When a later
 * piece has fewer channels, FFmpeg reads the missing ones from address 0. Here each piece is looked at first: another kind gets a
 * converter of its own, which makes the same channels and rate of it as before, because the Java side asked for those once.
 *
 * FFmpeg itself stays Jellyfin's libffmpegJNI.so, looked up at run time. The headers in ffmpeg/ are of the version in it (6.0);
 * VeraFfmpeg.kt only installs this for that version.
 */
#include <android/log.h>
#include <dlfcn.h>
#include <jni.h>
#include <stdint.h>
#include <string.h>

#include "libavcodec/avcodec.h"
#include "libavutil/opt.h"
#include "libswresample/swresample.h"

#define LOG(...) __android_log_print(ANDROID_LOG_WARN, "VeraFfmpeg", __VA_ARGS__)

/* (what FfmpegAudioDecoder.java knows) */
#define ERROR_INVALID_DATA (-1)
#define ERROR_OTHER (-2)

#define USED(X)                                                                                          \
  X(av_packet_alloc) X(av_packet_free) X(avcodec_send_packet) X(avcodec_receive_frame) X(av_frame_alloc) \
  X(av_frame_free) X(av_get_bytes_per_sample) X(av_sample_fmt_is_planar) X(av_channel_layout_compare)    \
  X(av_channel_layout_uninit) X(av_opt_get_chlayout) X(av_opt_get_sample_fmt) X(av_opt_get_int)          \
  X(swr_alloc_set_opts2) X(swr_init) X(swr_free) X(swr_convert) X(swr_get_out_samples)

#define DECLARE(name) static __typeof__(name) *p_##name;
USED(DECLARE)

static jmethodID grow_output;

/* What a converter takes or makes */
typedef struct Kind {
  AVChannelLayout layout;
  enum AVSampleFormat format;
  int64_t rate;
} Kind;

static int kind_of(SwrContext *from, int in, Kind *kind) {
  memset(kind, 0, sizeof(*kind));
  return p_av_opt_get_chlayout(from, in ? "ichl" : "ochl", 0, &kind->layout) < 0 ||
                 p_av_opt_get_sample_fmt(from, in ? "isf" : "osf", 0, &kind->format) < 0 ||
                 p_av_opt_get_int(from, in ? "isr" : "osr", 0, &kind->rate) < 0
             ? -1
             : 0;
}

static int takes(SwrContext *converter, const AVFrame *frame, int64_t rate) {
  Kind in;
  int same = kind_of(converter, 1, &in) == 0 && in.format == frame->format && in.rate == rate &&
             p_av_channel_layout_compare(&in.layout, &frame->ch_layout) == 0;
  p_av_channel_layout_uninit(&in.layout);
  return same;
}

/* The converter for this piece, kept in context->opaque: that's where Media3's own code frees it. NULL: this piece can't be played. */
static SwrContext *converter_for(AVCodecContext *context, const AVFrame *frame) {
  SwrContext *now = context->opaque;
  int64_t rate = frame->sample_rate > 0 ? frame->sample_rate : context->sample_rate;
  if (now && takes(now, frame, rate)) return now;

  Kind out;
  if (now) {
    if (kind_of(now, 0, &out) < 0) {
      p_av_channel_layout_uninit(&out.layout);
      return NULL;
    }
  }
  SwrContext *next = NULL;
  int result = now ? p_swr_alloc_set_opts2(&next, &out.layout, out.format, (int)out.rate, &frame->ch_layout, frame->format, (int)rate, 0, NULL)
                   : p_swr_alloc_set_opts2(&next, &context->ch_layout, context->request_sample_fmt, context->sample_rate, &frame->ch_layout,
                                           frame->format, (int)rate, 0, NULL);
  int channels = now ? out.layout.nb_channels : context->ch_layout.nb_channels;
  if (now) p_av_channel_layout_uninit(&out.layout);
  if (result >= 0) result = p_swr_init(next);
  if (result < 0) {
    LOG("no converter for %d channels, format %d (%d)", frame->ch_layout.nb_channels, frame->format, result);
    p_swr_free(&next);
    return NULL;
  }
  if (now) {
    LOG("the sound changed: %d channels, format %d, %d Hz now, still played as %d channels", frame->ch_layout.nb_channels, frame->format, (int)rate, channels);
    p_swr_free(&now);
  }
  context->opaque = next;
  return next;
}

static int is_whole(const AVFrame *frame) {
  if (frame->format < 0) return 0;
  int planes = p_av_sample_fmt_is_planar(frame->format) ? frame->ch_layout.nb_channels : 1;
  if (planes < 1 || !frame->extended_data) return 0;
  for (int i = 0; i < planes; i++)
    if (!frame->extended_data[i]) return 0;
  return 1;
}

static int error_of(int result) { return result == AVERROR_INVALIDDATA ? ERROR_INVALID_DATA : ERROR_OTHER; }

/* One packet, all of its sound; how many bytes were written, or an error */
static int decode(JNIEnv *env, jobject thiz, AVCodecContext *context, AVPacket *packet, jobject buffer, uint8_t *output, int size) {
  int result = p_avcodec_send_packet(context, packet);
  if (result) return error_of(result);
  int written = 0;
  for (;;) {
    AVFrame *frame = p_av_frame_alloc();
    if (!frame) return ERROR_INVALID_DATA;
    result = p_avcodec_receive_frame(context, frame);
    if (result) {
      p_av_frame_free(&frame);
      return result == AVERROR(EAGAIN) ? written : error_of(result);
    }
    SwrContext *converter = is_whole(frame) ? converter_for(context, frame) : NULL;
    if (!converter) {
      /* (a moment of silence) */
      p_av_frame_free(&frame);
      continue;
    }
    Kind out;
    int known = kind_of(converter, 0, &out);
    int channels = out.layout.nb_channels;
    p_av_channel_layout_uninit(&out.layout);
    int each = known < 0 ? 0 : channels * p_av_get_bytes_per_sample(out.format);
    int samples = p_swr_get_out_samples(converter, frame->nb_samples);
    if (each <= 0 || samples < 0 || samples > (INT32_MAX - written) / each) {
      p_av_frame_free(&frame);
      return ERROR_INVALID_DATA;
    }
    int needed = written + samples * each;
    if (needed > size) {
      jobject larger = (*env)->CallObjectMethod(env, thiz, grow_output, buffer, needed);
      output = (*env)->ExceptionCheck(env) || !larger ? NULL : (*env)->GetDirectBufferAddress(env, larger);
      if (larger) (*env)->DeleteLocalRef(env, larger);
      if (!output) {
        p_av_frame_free(&frame);
        return ERROR_OTHER;
      }
      size = needed;
    }
    uint8_t *to = output + written;
    result = p_swr_convert(converter, &to, samples, (const uint8_t **)frame->extended_data, frame->nb_samples);
    p_av_frame_free(&frame);
    if (result < 0) return ERROR_INVALID_DATA;
    written += result * each;
  }
}

static jint decode_packet(JNIEnv *env, jobject thiz, jlong context, jobject input, jint input_size, jobject buffer, jobject output, jint output_size) {
  if (!context || !input || !buffer || !output || input_size < 0 || output_size < 0) return ERROR_INVALID_DATA;
  uint8_t *from = (*env)->GetDirectBufferAddress(env, input);
  uint8_t *to = (*env)->GetDirectBufferAddress(env, output);
  if (!from || !to) return ERROR_INVALID_DATA;
  AVPacket *packet = p_av_packet_alloc();
  if (!packet) return ERROR_INVALID_DATA;
  packet->data = from;
  packet->size = input_size;
  int result = decode(env, thiz, (AVCodecContext *)(intptr_t)context, packet, buffer, to, output_size);
  p_av_packet_free(&packet);
  return result;
}

/* Puts decode_packet in the place of Media3's */
JNIEXPORT jboolean JNICALL Java_com_notdxbi_dxbi_tv_playback_VeraFfmpeg_install(JNIEnv *env, jobject thiz, jclass decoder) {
  void *ffmpeg = dlopen("libffmpegJNI.so", RTLD_NOW);
  if (!ffmpeg) {
    LOG("FFmpeg isn't there: %s", dlerror());
    return JNI_FALSE;
  }
#define FIND(name)                                             \
  if (!(p_##name = (__typeof__(name) *)dlsym(ffmpeg, #name))) { \
    LOG("FFmpeg has no " #name);                               \
    return JNI_FALSE;                                          \
  }
  USED(FIND)
  grow_output = (*env)->GetMethodID(env, decoder, "growOutputBuffer", "(Landroidx/media3/decoder/SimpleDecoderOutputBuffer;I)Ljava/nio/ByteBuffer;");
  if (!grow_output) return JNI_FALSE;
  JNINativeMethod ours = {"ffmpegDecode", "(JLjava/nio/ByteBuffer;ILandroidx/media3/decoder/SimpleDecoderOutputBuffer;Ljava/nio/ByteBuffer;I)I",
                          (void *)decode_packet};
  return (*env)->RegisterNatives(env, decoder, &ours, 1) == JNI_OK;
}
