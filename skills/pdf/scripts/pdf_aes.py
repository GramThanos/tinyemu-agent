# SPDX-License-Identifier: GPL-3.0-or-later
"""pdf_aes.py: turn on pypdf's AES (encrypting and opening AES-encrypted PDFs) in Pyodide.

pypdf picks its cryptography library when it is first imported, and Pyodide keeps one
interpreter across python commands: once any run imported pypdf without `cryptography`
loaded, AES stays off ("cryptography>=3.1 is required for AES algorithm"). Your own
script must name the package, so that Pyodide loads it, and then call enable_aes():

    import cryptography                      # in YOUR script: this is what loads it
    import sys; sys.path.insert(0, '/agent/skills/pdf/scripts')
    from pdf_aes import enable_aes
    enable_aes()
"""

import importlib


def enable_aes():
    """Point pypdf at the cryptography package; returns pypdf's (provider, version)."""
    try:
        import cryptography  # noqa: F401
    except ImportError:
        raise RuntimeError('cryptography is not loaded: put "import cryptography" at the top of your '
                           'own script (Pyodide loads only the packages your script names)') from None
    import pypdf._crypt_providers as providers
    import pypdf._encryption as encryption
    providers = importlib.reload(providers)
    for name in dir(providers):
        if not name.startswith('_') and hasattr(encryption, name):
            setattr(encryption, name, getattr(providers, name))
    return providers.crypt_provider
