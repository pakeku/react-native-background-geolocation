# Play Services is compileOnly (issue #25): R8 must not fail on the
# missing classes in apps that do not include Play Services.
-dontwarn com.google.android.gms.**
