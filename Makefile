UUID = lidstream@kevinzhow.com
SYSTEM_SETUP = $(CURDIR)/system/configure-upower

# Plain zip instead of `gnome-extensions pack`: same artifact (metadata.json
# at the zip root), and pack segfaults on some builds (seen on GNOME 50.1)
pack:
	mkdir -p dist
	rm -f dist/$(UUID).shell-extension.zip
	cd extension && zip -qr ../dist/$(UUID).shell-extension.zip extension.js lid-helper.js metadata.json

install: pack
	gnome-extensions install --force dist/$(UUID).shell-extension.zip

setup-system:
	sudo "$(SYSTEM_SETUP)" install

remove-system:
	sudo "$(SYSTEM_SETUP)" uninstall

system-status:
	@status=0; "$(SYSTEM_SETUP)" status || status=$$?; test $$status -le 1

.PHONY: pack install setup-system remove-system system-status
