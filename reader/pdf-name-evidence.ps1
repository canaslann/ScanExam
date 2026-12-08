$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
$dictionary = @{}
$lines = @()
# The standard Windows Turkish spell checker. "=" marks an accepted spelling.
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
[ComImport,Guid("8E018A9D-2415-4677-BF08-794EA61F94BB"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISpellFactory {
 void get_SupportedLanguages(out IEnumString languages);
 void IsSupported([MarshalAs(UnmanagedType.LPWStr)] string language,out int supported);
 void CreateSpellChecker([MarshalAs(UnmanagedType.LPWStr)] string language, out ISpell checker);
}
[ComImport,Guid("B6FD0B71-E2BC-4653-8D05-F197E412770B"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface ISpell {
 void get_LanguageTag([MarshalAs(UnmanagedType.LPWStr)] out string lang);
 void Check([MarshalAs(UnmanagedType.LPWStr)] string text, out IErrors errors);
 void Suggest([MarshalAs(UnmanagedType.LPWStr)] string word, out IEnumString suggestions);
}
[ComImport,Guid("803E3BD4-2828-4410-8290-418D1D73C762"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IErrors { void Next([MarshalAs(UnmanagedType.IUnknown)] out object error); }
public static class ScanSpell {
    static ISpell checker;
    public static string[] Lookup(string word) {
        if (checker == null) {
            var type = Type.GetTypeFromCLSID(new Guid("7AB36653-1796-484B-BDFA-E74F1DB7C1DC"));
            var factory = (ISpellFactory)Activator.CreateInstance(type);
            factory.CreateSpellChecker("tr-TR", out checker);
        }
        IErrors errors;
        checker.Check(word, out errors);
        object firstError;
        errors.Next(out firstError);
        var words = new List<string>();
        if (firstError == null) words.Add("=");
        IEnumString suggestions;
        checker.Suggest(word, out suggestions);
        var item = new string[1];
        while (words.Count < 16 && suggestions.Next(1, item, IntPtr.Zero) == 0)
            words.Add(item[0]);
        return words.ToArray();
    }
}
"@

foreach ($word in $request.words) {
    try { $dictionary[$word] = @([ScanSpell]::Lookup($word)) } catch { $dictionary[$word] = @() }
}
if ($request.images.Count -eq 0) {
    ConvertTo-Json -InputObject @{dictionary=$dictionary; lines=$lines} -Depth 4 -Compress
    return
}

try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
    $null=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
    $null=[Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
    $null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $null=[Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
    $operationTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    }
    function Wait-Result($operation, [Type]$type) {
        $task = $operationTask.MakeGenericMethod($type).Invoke($null, @($operation))
        return $task.GetAwaiter().GetResult()
    }
    $ocr=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('tr'))
    if ($ocr) {
        foreach ($image in $request.images) {
            $bytes = [Convert]::FromBase64String($image)
            $memory = [IO.MemoryStream]::new($bytes)
            $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
            try {
                $decoder = Wait-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
                $bitmap = Wait-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
                try {
                    $result = Wait-Result ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
                    $lines += $result.Text
                } finally { $bitmap.Dispose() }
            } finally { $stream.Dispose(); $memory.Dispose() }
        }
    }
} catch { $lines = @() }
ConvertTo-Json -InputObject @{dictionary=$dictionary; lines=$lines} -Depth 4 -Compress
