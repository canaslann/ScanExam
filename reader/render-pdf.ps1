param(
    [Parameter(Mandatory = $true)][string]$Directory,
    [Parameter(Mandatory = $true)][int]$MaxPages,
    [Parameter(Mandatory = $true)][long]$MaxBytes
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFolder, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]

$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1
}
$operationTask = $asTask | Where-Object { $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }
$actionTask = $asTask | Where-Object { -not $_.IsGenericMethod -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction' }

function Wait-Operation($Operation, [Type]$ResultType) {
    $task = $operationTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    return $task.GetAwaiter().GetResult()
}

try {
    $folder = Wait-Operation ([Windows.Storage.StorageFolder]::GetFolderFromPathAsync($Directory)) ([Windows.Storage.StorageFolder])
    $source = Wait-Operation ($folder.GetFileAsync('source.pdf')) ([Windows.Storage.StorageFile])
    $document = Wait-Operation ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($source)) ([Windows.Data.Pdf.PdfDocument])
} catch {
    exit 2
}

if ($document.IsPasswordProtected -or $document.PageCount -lt 1) { exit 2 }
if ($document.PageCount -gt $MaxPages) { exit 3 }

$totalBytes = 0L
for ($index = 0; $index -lt $document.PageCount; $index++) {
    $page = $document.GetPage($index)
    try {
        $options = New-Object Windows.Data.Pdf.PdfPageRenderOptions
        $size = $page.Size
        $scale = [Math]::Min(2.5, 3400 / [Math]::Max($size.Width, $size.Height))
        $options.DestinationWidth = [uint32][Math]::Max(1, [Math]::Round($size.Width * $scale))
        $options.DestinationHeight = [uint32][Math]::Max(1, [Math]::Round($size.Height * $scale))
        $options.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder]::JpegEncoderId
        $file = Wait-Operation ($folder.CreateFileAsync(('page-{0}.jpg' -f ($index + 1)))) ([Windows.Storage.StorageFile])
        $stream = Wait-Operation ($file.OpenAsync([Windows.Storage.FileAccessMode]::ReadWrite)) ([Windows.Storage.Streams.IRandomAccessStream])
        try {
            $task = $actionTask.Invoke($null, @($page.RenderToStreamAsync($stream, $options)))
            $null = $task.GetAwaiter().GetResult()
            $totalBytes += $stream.Size
        } finally { $stream.Dispose() }
    } finally { $page.Dispose() }
    if ($totalBytes -gt $MaxBytes) { exit 4 }
}

Write-Output $document.PageCount
