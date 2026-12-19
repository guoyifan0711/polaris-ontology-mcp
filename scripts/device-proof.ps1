# The caller supplies only data over an anonymous pipe. No input is evaluated.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$key = $null
$signer = $null
try {
    $name = [Console]::In.ReadLine()
    $enroll = [Console]::In.ReadLine()
    $data = [Console]::In.ReadLine()
    if ($name -cnotmatch '\APolaris\.Ontology\.MCP\.Device\.v1\.(?:[0-9a-f]{64}|Test\.[0-9a-f]{32})\z' -or
        $enroll -cnotmatch '\A[01]\z' -or !$data -or $data.Length -gt 1024) { exit 1 }
    $message = [Convert]::FromBase64String($data)
    $provider = [System.Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
    $algorithm = [System.Security.Cryptography.CngAlgorithm]::ECDsaP256
    $silent = [System.Security.Cryptography.CngKeyOpenOptions]::Silent
    if ([System.Security.Cryptography.CngKey]::Exists($name, $provider, $silent)) {
        $key = [System.Security.Cryptography.CngKey]::Open($name, $provider, $silent)
    } elseif ($enroll -ceq '1') {
        $parameters = [System.Security.Cryptography.CngKeyCreationParameters]::new()
        $parameters.Provider = $provider
        $parameters.KeyCreationOptions = [System.Security.Cryptography.CngKeyCreationOptions]::None
        $parameters.ExportPolicy = [System.Security.Cryptography.CngExportPolicies]::None
        $parameters.KeyUsage = [System.Security.Cryptography.CngKeyUsages]::Signing
        # No overwrite or machine-key flags, even on simultaneous enrollment.
        $key = [System.Security.Cryptography.CngKey]::Create($algorithm, $name, $parameters)
    } else { exit 1 }
    if ($key.IsMachineKey -or $key.IsEphemeral -or $key.Provider -ne $provider -or
        $key.Algorithm -ne $algorithm -or $key.KeySize -ne 256 -or
        $key.KeyUsage -ne [System.Security.Cryptography.CngKeyUsages]::Signing -or
        $key.ExportPolicy -ne [System.Security.Cryptography.CngExportPolicies]::None) { exit 1 }
    $public = $key.Export([System.Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
    if ($public.Length -ne 72 -or [BitConverter]::ToUInt32($public,0) -ne 0x31534345 -or
        [BitConverter]::ToUInt32($public,4) -ne 32) { exit 1 }
    $point = [byte[]]::new(65)
    $point[0] = 4
    [Buffer]::BlockCopy($public, 8, $point, 1, 64)
    $signer = [System.Security.Cryptography.ECDsaCng]::new($key)
    $signature = $signer.SignData($message, [System.Security.Cryptography.HashAlgorithmName]::SHA256)
    if ($signature.Length -ne 64) { exit 1 }
    [Console]::Out.WriteLine([Convert]::ToBase64String($point))
    [Console]::Out.WriteLine([Convert]::ToBase64String($signature))
} catch {
    exit 1
} finally {
    if ($signer) { $signer.Dispose() }
    if ($key) { $key.Dispose() }
}
