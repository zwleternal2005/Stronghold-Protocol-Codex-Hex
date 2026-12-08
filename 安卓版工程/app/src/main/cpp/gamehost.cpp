#include <jni.h>
#include <android/log.h>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <thread>
#include <unistd.h>
#include <node.h>

namespace {
constexpr char tag[] = "StrongholdGame";
constexpr char readyPrefix[] = "@@ANDROID_READY ";

std::string argument(JNIEnv* env, jstring value) {
    const char* text = env->GetStringUTFChars(value, nullptr);
    if (!text) return {};
    std::string result(text);
    env->ReleaseStringUTFChars(value, text);
    return result;
}

void readOutput(JavaVM* vm, jobject service, jmethodID onReady, int fd) {
    JNIEnv* env = nullptr;
    const bool attached = vm->AttachCurrentThread(&env, nullptr) == JNI_OK;
    FILE* output = fdopen(fd, "r");
    if (output) {
        char* line = nullptr;
        size_t allocated = 0;
        while (getline(&line, &allocated, output) >= 0) {
            line[strcspn(line, "\r\n")] = '\0';
            if (attached && strncmp(line, readyPrefix, sizeof(readyPrefix) - 1) == 0) {
                jstring url = env->NewStringUTF(line + sizeof(readyPrefix) - 1);
                if (url) {
                    env->CallVoidMethod(service, onReady, url);
                    env->DeleteLocalRef(url);
                }
                if (env->ExceptionCheck()) env->ExceptionClear();
            } else {
                __android_log_write(ANDROID_LOG_INFO, tag, line);
            }
        }
        free(line);
        fclose(output);
    } else close(fd);
    if (attached) vm->DetachCurrentThread();
}
}

extern "C" JNIEXPORT jint JNICALL Java_org_stronghold_hex_android_GameService_runNode(
    JNIEnv* env, jobject service, jstring runtimeArg, jstring profileArg, jstring portArg) {
    std::string runtime = argument(env, runtimeArg);
    std::string profile = argument(env, profileArg);
    std::string port = argument(env, portArg);
    if (runtime.empty() || profile.empty() || port.empty() || chdir(runtime.c_str()) != 0) return 70;
    if (setenv("PORT", port.c_str(), 1) != 0 || setenv("SP_LOCAL_PROFILE_DIR", profile.c_str(), 1) != 0) return 71;
    JavaVM* vm = nullptr;
    env->GetJavaVM(&vm);
    jmethodID onReady = env->GetMethodID(env->GetObjectClass(service), "onNativeReady", "(Ljava/lang/String;)V");
    if (!onReady) return 72;
    jobject serviceRef = env->NewGlobalRef(service);
    if (!serviceRef) return 73;
    int channel[2];
    if (pipe(channel) != 0) { env->DeleteGlobalRef(serviceRef); return 74; }
    int originalOut = dup(STDOUT_FILENO);
    int originalErr = dup(STDERR_FILENO);
    dup2(channel[1], STDOUT_FILENO);
    dup2(channel[1], STDERR_FILENO);
    close(channel[1]);
    std::thread reader(readOutput, vm, serviceRef, onReady, channel[0]);
    std::string executable = "node";
    std::string program = runtime + "/android-start.mjs";
    char* argv[] = {executable.data(), program.data(), nullptr};
    const int result = node::Start(2, argv);
    fflush(stdout);
    fflush(stderr);
    if (originalOut >= 0) { dup2(originalOut, STDOUT_FILENO); close(originalOut); }
    else close(STDOUT_FILENO);
    if (originalErr >= 0) { dup2(originalErr, STDERR_FILENO); close(originalErr); }
    else close(STDERR_FILENO);
    reader.join();
    env->DeleteGlobalRef(serviceRef);
    return result;
}
